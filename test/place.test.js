import {test} from 'node:test';
import assert from 'node:assert/strict';
import {words,makePlan,targetFor,compare,newDoc,editDoc,advanceRead,submitRecall,beginReview,maskText,cleanDoc,applyTextChange,assessRecall,configureTolerance} from '../public/assets/place-engine.js';
import {applyChange} from '../public/assets/progress.js';
const now=1780000000000;
const source='Olá, mundo! Uma segunda frase. Terceira frase. A quarta frase. Última frase.';
function complete(d){const p=makePlan(d.source,d.mode);let count=0;while(d.cursor<p.steps.length){assert.ok(count++<300);d=d.phase===0?advanceRead(d,now+count):submitRecall(d,targetFor(d,p).text,now+count).next;}return d;}
test('segmentation preserves original lexical sequence and creates links',()=>{const p=makePlan(source);assert.deepEqual(words(p.units.join(' ')),words(source));assert.ok(p.steps.some(x=>x.kind==='link'));assert.equal(p.steps.at(-1).kind,'final');});
test('NFC normalization and long sentence segmentation',()=>{assert.equal(makePlan('Cafe\u0301.').count,1);const s=Array(64).fill('palavra').join(' ');assert.equal(makePlan(s).units.length,3);assert.deepEqual(words(makePlan(s).units.join(' ')),words(s));});
test('comparison detects omission, insertion, order and spelling',()=>{assert.equal(compare('Olá, mundo!','olá mundo').exact,true);for(const v of ['ola mundo','mundo olá','olá','olá mundo mundo']){assert.equal(compare('Olá mundo',v).exact,false);assert.ok(compare('Olá mundo',v).accuracy<100);}});
test('classic increases cumulative scope and has no assisted stages',()=>{let d=newDoc('Teste',source,'classic',now);const p=makePlan(source,'classic');assert.ok(p.steps.slice(0,-1).every(s=>s.from===0));d=advanceRead(d,now+1);assert.equal(d.phase,3);assert.equal(complete(d).cursor,p.steps.length);});
test('adaptive assists but does not credit mastery until unaided recall',()=>{let d=newDoc('Teste',source,'adaptive',now);const p=makePlan(source);d=advanceRead(d,now+1);assert.equal(d.phase,1);d=submitRecall(d,targetFor(d,p).text,now+2).next;assert.equal(d.cursor,0);assert.equal(d.phase,2);d=submitRecall(d,targetFor(d,p).text,now+3).next;assert.equal(d.phase,3);assert.equal(d.cursor,0);d=submitRecall(d,targetFor(d,p).text,now+4).next;assert.equal(d.cursor,1);assert.ok(!maskText('palavra',1).includes('palavra'));});
test('final recall starts hidden and rejects results below tolerance',()=>{let d=newDoc('Teste',source,'adaptive',now);const p=makePlan(source);while(d.cursor<p.steps.length-1)d=d.phase===0?advanceRead(d,now+1):submitRecall(d,targetFor(d,p).text,now+2).next;assert.equal(d.phase,3);const failed=submitRecall(d,'olá',now+3).next;assert.equal(failed.cursor,d.cursor);assert.notEqual(failed.repair,null);const fixed=submitRecall(advanceRead(failed,now+4),targetFor(failed,p).text,now+5).next;assert.equal(fixed.phase,3);assert.equal(fixed.repair,null);const end=submitRecall(fixed,source,now+6).next;assert.equal(end.cursor,p.steps.length);assert.equal(end.due,now+6+600000);assert.equal(end.reviewLevel,1);});
test('spaced review begins unaided and extends interval after correct response',()=>{const d=complete(newDoc('Teste',source,'adaptive',now));const rev=beginReview(d,d.due);assert.equal(rev.phase,3);const next=submitRecall(rev,source,d.due).next;assert.equal(next.reviewLevel,2);assert.equal(next.due,d.due+86400000);assert.ok(cleanDoc(next,d.due));});
test('invalid data and excessively large texts are rejected',()=>{assert.throws(()=>makePlan(''));assert.throws(()=>makePlan('x '.repeat(1501)));const d=newDoc('Teste',source,'adaptive',now);assert.equal(cleanDoc({...d,cursor:999999},now),null);assert.equal(cleanDoc({...d,phase:9},now),null);assert.deepEqual(cleanDoc(d,now),d);});
test('sync is additive, preserves other modes and ignores stale deletes',()=>{const d=newDoc('Teste',source,'adaptive',now),data={events:[],library:{study:[{id:'existing'}]},reviews:{},preferences:{}};applyChange(data,{textChange:{id:'a',updated:now,doc:d}});assert.equal(data.library.study[0].id,'existing');applyTextChange(data,{id:'a',updated:now-1,doc:null});assert.ok(data.library.texts.a.doc);applyTextChange(data,{id:'a',updated:now+1,doc:null});assert.equal(data.library.texts.a.doc,null);});

test('renaming and equivalent formatting preserve progress and review schedule',()=>{
  const d=complete(newDoc('Original',source,'adaptive',now));
  const revised=editDoc(d,'Novo título',source.toUpperCase(),now+500);
  assert.equal(revised.title,'Novo título');assert.equal(revised.created,d.created);
  for(const key of ['cursor','phase','attempts','last','reviewLevel','due','repair'])assert.equal(revised[key],d[key]);
  assert.ok(cleanDoc(revised,now+500));
});
test('word changes preserve only unchanged completed prefix and invalidate final review',()=>{
  const d=complete(newDoc('Original',source,'adaptive',now));
  const revised=editDoc(d,'Original',source.replace('Última frase','Nova frase'),now+500);
  assert.ok(revised.cursor>0);assert.ok(revised.cursor<d.cursor);
  assert.equal(revised.phase,0);assert.equal(revised.reviewLevel,0);assert.equal(revised.due,null);
  assert.equal(revised.repair,null);assert.equal(revised.created,d.created);
  assert.ok(cleanDoc(revised,now+500));assert.equal(complete(revised).cursor,makePlan(revised.source).steps.length);
});
test('changing the first phrase resets only this text and preserves its existing id on sync',()=>{
  const d=complete(newDoc('Original',source,'classic',now));
  const revised=editDoc(d,'Revisado',source.replace('Olá','Adeus'),now+500);
  assert.equal(revised.cursor,0);assert.equal(revised.mode,'classic');
  const data={library:{texts:{a:{updated:d.updated,doc:d},b:{updated:d.updated,doc:d}}}};
  applyTextChange(data,{id:'a',updated:revised.updated,doc:revised});
  assert.equal(data.library.texts.a.doc.source,revised.source);assert.equal(data.library.texts.b.doc.source,source);
  assert.equal(Object.keys(data.library.texts).length,2);
});
test('invalid edits do not mutate the original',()=>{
  const d=newDoc('Original',source,'classic',now);
  assert.throws(()=>editDoc(d,'Novo','',now+1));
  assert.throws(()=>editDoc(d,'Novo','a '.repeat(1501),now+1));
  assert.equal(d.source,source);assert.equal(d.title,'Original');
});

test('default tolerance accepts 99% without inflating accuracy; strict mode remains available',()=>{
  let d=advanceRead(newDoc('T','Uma palavra '.repeat(50).trim(),'classic',now),now+1);
  // Use the full text as the final target, not just the first 28-word unit.
  const plan=makePlan(d.source,d.mode);d={...d,cursor:plan.steps.length-1,phase:3};
  const answer=d.source.replace('Uma','Unma');const r=assessRecall(d,answer);
  assert.equal(r.accuracy,99);assert.equal(r.approved,true);
  const pass=submitRecall(d,answer,now+2);assert.equal(pass.next.cursor,plan.steps.length);assert.equal(pass.next.last,99);assert.equal(pass.next.lastApproval,'tolerance');
  d=configureTolerance(d,0,now+2,'strict');assert.equal(assessRecall(d,answer).approved,false);
  assert.equal(submitRecall(d,answer,now+3).next.cursor,d.cursor);
});
test('manual acceptance advances the original phase without penalties or falsifying score',()=>{
  let d=advanceRead(newDoc('T','Bom dia a todos.','adaptive',now),now+1);
  const answer='Bom dias a todos';
  const r=assessRecall(d,answer);assert.equal(r.approved,false);
  const a=submitRecall(d,answer,now+2,'accept');assert.equal(a.next.phase,2);assert.equal(a.next.cursor,0);assert.equal(a.next.last,75);assert.equal(a.next.lastApproval,'manual');assert.equal(a.next.attempts,d.attempts+1);
  assert.ok(cleanDoc(a.next,now+2));
  assert.throws(()=>submitRecall(d,' ',now+2,'accept'));
});
test('retry stays in the same phase; review retains directed repair; manual passes full review',()=>{
  let d=complete(newDoc('T',source,'classic',now));d=beginReview(d,d.due);
  const retry=submitRecall(d,'olá',d.due,'retry').next;
  assert.equal(retry.phase,d.phase);assert.equal(retry.cursor,d.cursor);assert.equal(retry.repair,d.repair);assert.equal(retry.reviewLevel,d.reviewLevel);assert.equal(retry.due,d.due);
  const review=submitRecall(d,'olá',d.due,'review').next;assert.equal(review.phase,0);assert.notEqual(review.repair,null);
  const accepted=submitRecall(d,'olá mundo',d.due,'accept').next;
  assert.equal(accepted.cursor,makePlan(d.source,d.mode).steps.length);assert.equal(accepted.reviewLevel,d.reviewLevel+1);assert.equal(accepted.lastApproval,'manual');
});
test('tolerance survives cleanDoc and edits, old docs get default, invalid settings rejected',()=>{
  let d=newDoc('T',source,'adaptive',now);
  const {maxError,lastApproval,...legacy}=d;assert.equal(cleanDoc(legacy,now).maxError,5);
  d=configureTolerance(d,12,now+1);assert.equal(cleanDoc(d,now+1).maxError,12);
  assert.equal(editDoc(d,'Nova','Texto novo.',now+2).maxError,12);
  assert.throws(()=>configureTolerance(d,100));assert.throws(()=>configureTolerance(d,-1));assert.equal(cleanDoc({...d,maxError:100},now+2),null);
});

test('weighted evaluation distinguishes typos, accents and memory errors',()=>{
  assert.equal(compare('Bom dia a todos','Bom dia a tods','strict').accuracy,75);
  assert.equal(compare('Bom dia a todos','Bom dia a tods','intelligent').accuracy,97.5);
  assert.equal(compare('Bom dia a todos','Bom dia a tods','flexible').accuracy,98.75);
  assert.equal(compare('Bom dia a todos','Bom dia a vocês','intelligent').accuracy,75);
  assert.equal(compare('Bom dia a todos','Bom dia a','intelligent').accuracy,75);
  assert.equal(compare('Bom dia a todos','Bom dia a todos todos','intelligent').accuracy,75);
  assert.ok(compare('Bom dia a todos','dia Bom a todos','intelligent').accuracy<100);
  assert.equal(compare('Café','Cafe','intelligent').accuracy,100);
  assert.equal(compare('Café','Cafe','intelligent').exact,false);
  assert.equal(compare('Café','Cafe','strict').accuracy,0);
  assert.equal(compare('Conta 1234','Conta 1235','flexible').accuracy,50);
  assert.equal(compare('não vou','vou','flexible').accuracy,50);
});
test('weighted diagnostics reflect the same alignment',()=>{
  const r=compare('Café realmente todos','Cafe realment todos extra','intelligent');
  assert.equal(r.accuracy,63.33);assert.equal(r.differences.accent,1);
  assert.equal(r.differences.minor,1);assert.equal(r.differences.added,1);
  assert.equal(r.differences.replaced,0);assert.equal(r.errorWeight,1.1);
  assert.equal(compare('realmente','realmetne','intelligent').accuracy,90);
  assert.equal(compare('casa','caso','intelligent').accuracy,0);
  assert.equal(compare('realmente','realmnte','flexible').accuracy,95);
});
test('hybrid criteria preserve decimals and prior progress',()=>{
  let d=advanceRead(newDoc('T','Bom dia a todos.','classic',now),now+1);
  assert.equal(d.evaluationMode,'intelligent');
  const next=submitRecall(d,'Bom dia a tods',now+2).next;
  assert.equal(next.last,97.5);assert.equal(next.lastEvaluationMode,'intelligent');assert.equal(next.lastApproval,'tolerance');
  assert.deepEqual(cleanDoc(next,now+2),next);
  const configured=configureTolerance(next,0,now+3,'strict');
  assert.equal(configured.last,97.5);assert.equal(configured.lastEvaluationMode,'intelligent');
  assert.equal(configured.cursor,next.cursor);assert.equal(configured.evaluationMode,'strict');
  assert.equal(editDoc(configured,'T','Outro conteúdo.',now+4).evaluationMode,'strict');
  const {evaluationMode,lastEvaluationMode,...legacy}=next;
  assert.equal(cleanDoc(legacy,now+2).evaluationMode,'intelligent');
  assert.equal(cleanDoc(legacy,now+2).lastEvaluationMode,'strict');
  assert.equal(cleanDoc({...next,evaluationMode:'invalid'},now+2),null);
  assert.throws(()=>configureTolerance(next,5,now+3,'invalid'));
});
