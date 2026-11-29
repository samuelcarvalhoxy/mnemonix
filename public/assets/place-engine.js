export function words(text){return String(text).normalize('NFC').toLocaleLowerCase('pt-BR').match(/[\p{L}\p{N}]+(?:[-’'][\p{L}\p{N}]+)*/gu)||[]}

export function makePlan(source,mode='adaptive'){
  const raw=String(source);const w=words(raw);if(!w.length||w.length>1500||raw.length>12000)throw Error('Use um texto de 1 a 1.500 palavras, com até 12.000 caracteres.');
  const normalized=raw.normalize('NFC');
  const sentences=typeof Intl.Segmenter==='function'?[...new Intl.Segmenter('pt-BR',{granularity:'sentence'}).segment(normalized)].map(s=>s.segment):normalized.split(/(?<=[.!?])\s+/);
  const units=[];for(const sentence of sentences){const spans=[...sentence.matchAll(/[\p{L}\p{N}]+(?:[-’'][\p{L}\p{N}]+)*/gu)];if(!spans.length){if(units.length)units[units.length-1]+=' '+sentence.trim();continue;}let start=0;for(let i=28;i<spans.length;i+=28){const end=spans[i].index;units.push(sentence.slice(start,end).trim());start=end;}units.push(sentence.slice(start).trim());}
  if(words(units.join(' ')).join(' ')!==w.join(' '))throw Error('Não foi possível dividir o texto sem alterar as palavras.');
  const steps=[];const width=mode==='classic'?units.length:3;
  for(let start=0;start<units.length;start+=width){const end=Math.min(units.length,start+width);for(let i=start;i<end;i++)steps.push({kind:'learn',from:start,to:i+1});if(start>0)steps.push({kind:'link',from:start-1,to:start+1});}
  steps.push({kind:'final',from:0,to:units.length});return {units,steps,count:w.length};
}

export function targetFor(doc,plan){const s=doc.repair!==null?{kind:'repair',from:doc.repair,to:doc.repair+1}:plan.steps[doc.cursor];if(!s)return null;return {...s,text:s.kind==='final'?doc.source:plan.units.slice(s.from,s.to).join(' ')}}

export function compare(expected,actual){
  const a=words(expected),b=words(actual);if(b.length>2000)throw Error('A resposta é muito longa. Limite de 2.000 palavras.');
  let first=0;while(first<a.length&&first<b.length&&a[first]===b[first])first++;
  if(first===a.length&&first===b.length)return {exact:true,accuracy:100,first,expected:'',actual:''};
  let previous=Array.from({length:b.length+1},(_,i)=>i);
  for(let i=1;i<=a.length;i++){const row=[i];for(let j=1;j<=b.length;j++)row[j]=Math.min(row[j-1]+1,previous[j]+1,previous[j-1]+(a[i-1]===b[j-1]?0:1));previous=row;}
  return {exact:false,accuracy:Math.max(0,Math.min(99,Math.floor(100*(1-previous[b.length]/Math.max(1,a.length))))),first,expected:a[first]||'',actual:b[first]||''};
}

// Align recognized words without guessing meaning or treating transcription errors as certainty.
export function recallDifferences(expected,actual){
  const a=words(expected),b=words(actual);
  if(a.length>1500||b.length>2000)throw Error('Texto muito longo para análise.');
  const rows=Array.from({length:a.length+1},()=>new Uint16Array(b.length+1));
  for(let i=0;i<=a.length;i++)rows[i][0]=i;
  for(let j=0;j<=b.length;j++)rows[0][j]=j;
  for(let i=1;i<=a.length;i++)for(let j=1;j<=b.length;j++)rows[i][j]=Math.min(rows[i-1][j]+1,rows[i][j-1]+1,rows[i-1][j-1]+(a[i-1]===b[j-1]?0:1));
  let i=a.length,j=b.length;const changes=[];
  const counts={omitted:0,added:0,replaced:0};
  while(i||j){
    if(i&&j&&a[i-1]===b[j-1]&&rows[i][j]===rows[i-1][j-1]){i--;j--;continue;}
    if(i&&j&&rows[i][j]===rows[i-1][j-1]+1){changes.push({kind:'replaced',expected:a[--i],actual:b[--j]});counts.replaced++;}
    else if(i&&rows[i][j]===rows[i-1][j]+1){changes.push({kind:'omitted',expected:a[--i]});counts.omitted++;}
    else{changes.push({kind:'added',actual:b[--j]});counts.added++;}
  }
  return {...counts,examples:changes.reverse().slice(0,4)};
}

export const DEFAULT_MAX_ERROR=5;
export const maxErrorFor=doc=>Number.isInteger(doc?.maxError)&&doc.maxError>=0&&doc.maxError<=99?doc.maxError:DEFAULT_MAX_ERROR;
export function configureTolerance(doc,value,now=Date.now()){
  if(!Number.isInteger(value)||value<0||value>99)throw Error('Informe um percentual inteiro entre 0 e 99.');
  return {...doc,maxError:value,updated:Math.max(now,doc.updated+1)};
}
export function newDoc(title,source,mode,now=Date.now()){
  const plan=makePlan(source,mode);return {title:String(title).trim().slice(0,80)||'Meu texto',source:String(source),mode:mode==='classic'?'classic':'adaptive',cursor:0,phase:0,repair:null,attempts:0,last:null,lastApproval:null,maxError:DEFAULT_MAX_ERROR,reviewLevel:0,due:null,created:now,updated:now,unitCount:plan.units.length};
}

// A revised text keeps its identity. Credit only completed steps whose targets
// are still identical under the same comparison rules used by the trainer.
export function editDoc(doc,title,source,now=Date.now()){
  const next=newDoc(title,source,doc.mode,now);
  const oldPlan=makePlan(doc.source,doc.mode),plan=makePlan(next.source,next.mode);
  const sameWords=(a,b)=>words(a).join(' ')===words(b).join(' ');
  const stepText=(source,p,s)=>s.kind==='final'?source:p.units.slice(s.from,s.to).join(' ');
  const sameStep=(a,b)=>Boolean(a&&b&&a.kind===b.kind&&a.from===b.from&&a.to===b.to&&
    sameWords(stepText(doc.source,oldPlan,a),stepText(next.source,plan,b)));
  const equivalent=oldPlan.units.length===plan.units.length&&oldPlan.steps.length===plan.steps.length&&
    oldPlan.units.every((unit,i)=>sameWords(unit,plan.units[i]))&&
    sameWords(doc.source,next.source)&&oldPlan.steps.every((step,i)=>sameStep(step,plan.steps[i]));
  const updated=Math.max(now,doc.updated+1);
  if(equivalent)return {...doc,title:next.title,source:next.source,updated,unitCount:plan.units.length};
  let cursor=0;
  // Do not credit a final test of a different text, even if earlier steps match.
  while(cursor<doc.cursor&&plan.steps[cursor]?.kind!=='final'&&sameStep(oldPlan.steps[cursor],plan.steps[cursor]))cursor++;
  return {...next,maxError:maxErrorFor(doc),created:doc.created,updated,cursor,phase:plan.steps[cursor]?.kind==='final'?3:0};
}

export function advanceRead(doc,now=Date.now()){return {...doc,phase:doc.repair!==null||doc.mode==='classic'?3:1,updated:now}}

export function assessRecall(doc,answer){
  const target=targetFor(doc,makePlan(doc.source,doc.mode));
  if(!target||doc.phase===0)throw Error('Inicie a tentativa primeiro.');
  if(!words(answer).length)throw Error('Digite ou fale ao menos uma palavra antes de conferir.');
  const result=compare(target.text,answer);
  return {...result,minimum:100-maxErrorFor(doc),approved:result.accuracy>=100-maxErrorFor(doc)};
}

// An explicit decision only affects progression; never inflate measured precision.
export function submitRecall(doc,answer,now=Date.now(),decision='auto'){
  if(!['auto','accept','retry','review'].includes(decision))throw Error('Decisão de avaliação inválida.');
  const plan=makePlan(doc.source,doc.mode),target=targetFor(doc,plan),result=assessRecall(doc,answer);
  const approved=decision==='accept'||(decision==='auto'&&result.approved);
  const approval=approved?(result.exact?'exact':decision==='accept'&&!result.approved?'manual':'tolerance'):null;
  let next={...doc,maxError:maxErrorFor(doc),attempts:doc.attempts+1,last:result.accuracy,lastApproval:approval,updated:Math.max(now,doc.updated+1)};
  if(decision==='retry')return {next,result:{...result,approved:false,approval:null}};
  if(!approved){
    if(doc.phase===3&&(target.kind==='link'||target.kind==='final')){
      let offset=result.first;let idx=target.from;
      for(;idx<target.to-1;idx++){const n=words(plan.units[idx]).length;if(offset<n)break;offset-=n;}
      next.repair=idx;
      if(target.kind==='final'&&doc.reviewLevel>0)next.reviewLevel=Math.max(0,doc.reviewLevel-1);
    }
    next.phase=0;
  }else if(doc.phase<3){next.phase=doc.phase+1;}
  else if(doc.repair!==null){next.repair=null;next.phase=3;}
  else{
    next.cursor++;next.phase=plan.steps[next.cursor]?.kind==='final'?3:0;
    if(next.cursor===plan.steps.length){
      const intervals=[600000,86400000,3*86400000,7*86400000,15*86400000,30*86400000,60*86400000,90*86400000];
      next.reviewLevel=Math.min(intervals.length,doc.due!==null?doc.reviewLevel+1:1);
      next.due=now+intervals[next.reviewLevel-1];
    }
  }
  return {next,result:{...result,approved,approval}};
}

export function beginReview(doc,now=Date.now()){const p=makePlan(doc.source,doc.mode);if(doc.cursor!==p.steps.length)throw Error('Conclua o treino atual primeiro.');return {...doc,cursor:p.steps.length-1,phase:3,repair:null,updated:now};}

export function maskText(text,phase){let index=0;return text.replace(/[\p{L}\p{N}]+(?:[-’'][\p{L}\p{N}]+)*/gu,word=>{const i=index++;return phase===1?(i%2===0?'▁'.repeat(Math.min(10,Array.from(word).length)):word):phase===2?Array.from(word)[0]+'…':'▁'.repeat(Math.min(10,Array.from(word).length));});}

export function cleanDoc(value,now=Date.now()){
  if(!value||typeof value!=='object'||typeof value.title!=='string'||value.title.length>80||typeof value.source!=='string'||!['classic','adaptive'].includes(value.mode))return null;
  let p;try{p=makePlan(value.source,value.mode)}catch{return null}
  const integer=(v,a,b)=>Number.isInteger(v)&&v>=a&&v<=b;
  if(!integer(value.cursor,0,p.steps.length)||!integer(value.phase,0,3)||!integer(value.attempts,0,1000000)||!integer(value.reviewLevel,0,8)||!integer(value.created,1,now+300000)||!integer(value.updated,value.created,now+300000)||!(value.last===null||integer(value.last,0,100))||!(value.due===null||integer(value.due,1,now+100*86400000))||!(value.repair===null||integer(value.repair,0,p.units.length-1)))return null;
  if(value.cursor===p.steps.length&&(value.phase!==0||value.repair!==null||value.due===null||value.reviewLevel===0))return null;
  if(value.repair!==null&&(value.cursor>=p.steps.length||!['link','final'].includes(p.steps[value.cursor].kind)||value.repair<p.steps[value.cursor].from||value.repair>=p.steps[value.cursor].to))return null;
  if(value.maxError!==undefined&&!integer(value.maxError,0,99))return null;
  if(value.lastApproval!==undefined&&![null,'exact','tolerance','manual'].includes(value.lastApproval))return null;
  const {title,source,mode,cursor,phase,repair,attempts,last,reviewLevel,due,created,updated}=value;
  return {title,source,mode,cursor,phase,repair,attempts,last,lastApproval:value.lastApproval??(value.lastApproval===undefined&&last===100?'exact':null),maxError:maxErrorFor(value),reviewLevel,due,created,updated,unitCount:p.units.length};
}

export function applyTextChange(data,change){
  const current=data.library.texts||{};const previous=current[change.id];
  if(previous&&previous.updated>change.updated)return data;
  const active=Object.values(current).filter(x=>x.doc).length;
  if(change.doc&&!previous?.doc&&active>=12)return data;
  data.library.texts={...current,[change.id]:{updated:change.updated,doc:change.doc}};
  const deleted=Object.entries(data.library.texts).filter(([,v])=>!v.doc).sort((a,b)=>b[1].updated-a[1].updated);
  for(const [id] of deleted.slice(50))delete data.library.texts[id];
  return data;
}
