import {makePlan,targetFor,newDoc,editDoc,advanceRead,submitRecall,beginReview,maskText,assessRecall,maxErrorFor,configureTolerance,evaluationModeFor} from './place-engine.js';
import {esc} from './views.js';
import {voiceMarkup,mountVoice} from './place-voice.js';
import {checkQuota, planLimits} from './limits.js';
const date = value => new Intl.DateTimeFormat('pt-BR',{dateStyle:'short',timeStyle:'short'}).format(value);
const btn = (label,action,primary=false,extra='') => '<button class="btn '+(primary?'primary':'ghost')+'" type="button" data-place-action="'+action+'" '+extra+'>'+esc(label)+'</button>';
const progress = (value,max,label) => '<progress class="place-progress" value="'+value+'" max="'+max+'" aria-label="'+esc(label)+'"></progress>';
const modeName = doc => doc.mode==='classic'?'Clássico':'Adaptativo';
const evaluationName=mode=>({strict:'Rigoroso',intelligent:'Inteligente',flexible:'Flexível'}[mode]||'Rigoroso');
const percent=value=>Number(value).toLocaleString('pt-BR',{maximumFractionDigits:2})+'%';
const entries = data => Object.entries(data.library.texts||{}).filter(([,v])=>v.doc).sort((a,b)=>b[1].updated-a[1].updated);
let activeId=null;
let feedback='';
let error=false;
let identity=null;
let editing=null;
let pending=null;
let disposeVoice=()=>{};
export function unmountPlaceVoice(){disposeVoice();disposeVoice=()=>{};}
export function placeView(){return '<div id="place-root"></div>';}
export function mountPlace(root,context){
  if(!root)return;
  if(identity!==context.identity){activeId=null;editing=null;pending=null;feedback='';error=false;identity=context.identity;}
  const get=()=>context.getData();
  const item=()=>get().library.texts?.[activeId]?.doc;
  const save=(doc,id=activeId)=>context.save({textChange:{id,updated:doc?.updated??Date.now(),doc}});
  const limits=()=>context.limits||planLimits(context.plan);
  const planName=()=>limits().id==='premium'?'Premium':'Grátis';
  const quotaMessage=result=>{
    const l=result.limits;
    if(result.reason==='text_count')return 'Limite do plano '+planName()+': até '+l.maxTexts+' textos. Exclua um texto para adicionar outro; seu rascunho continua neste formulário.';
    if(result.reason==='words_per_text')return 'Limite do plano '+planName()+': até '+l.maxWordsPerText.toLocaleString('pt-BR')+' palavras por texto. Reduza o texto; seu rascunho continua neste formulário.';
    return 'Limite do plano '+planName()+': até '+l.maxTotalWords.toLocaleString('pt-BR')+' palavras no total. Reduza este ou outro texto; seu rascunho continua neste formulário.';
  };
  const assertQuota=(id,doc)=>{const result=checkQuota({plan:limits().id,texts:get().library.texts||{},change:{id,doc}});if(!result.ok)throw Error(quotaMessage(result));};
  const header='<div class="intro"><p class="eyebrow">MEMORIZAÇÃO TEXTUAL</p><h1>John Place</h1><p>Aprenda palavra por palavra, no seu ritmo. O treinador decide a próxima etapa.</p></div>';
  function show(message='',bad=false,focus=false){
    unmountPlaceVoice();
    feedback=message;error=bad;
    const doc=item();
    if(pending&&(!doc||pending.id!==activeId||pending.updated!==doc.updated))pending=null;
    if(!doc&&!editing)activeId=null;
    const status='<p id="place-feedback" class="message'+(bad?' error':'')+'" role="status">'+esc(message)+'</p>';
    if(editing){
      root.innerHTML='<div class="back">'+btn('Cancelar edição','cancel-edit')+'</div><div class="intro"><p class="eyebrow">JOHN PLACE · EDITAR</p><h1 tabindex="-1" id="place-stage">Editar texto</h1><p>Corrija palavras, frases ou o título sem precisar excluir o seu texto.</p></div><section class="surface stack place-editor"><form data-place-form="edit" class="fields"><label class="field"><span>Título</span><input class="input" name="title" maxlength="80" value="'+esc(editing.title)+'"></label><label class="field"><span>Texto original</span><textarea name="source" rows="12" maxlength="12000" required>'+esc(editing.source)+'</textarea></label><p class="muted small">Até '+limits().maxWordsPerText.toLocaleString('pt-BR')+' palavras no plano '+planName()+' e 12.000 caracteres. O método permanece o mesmo. Etapas concluídas que continuarem válidas serão mantidas; alterações no conteúdo podem exigir novas etapas e um novo teste integral.</p><div class="actions"><button type="submit" class="btn primary">Salvar alterações</button>'+btn('Cancelar','cancel-edit')+'</div>'+status+'</form></section>';
    }else if(!doc){
      const docs=entries(get());
      root.innerHTML=header+'<div class="split"><section class="surface stack"><h2>Novo texto</h2><p class="muted small">Plano '+planName()+': até '+limits().maxTexts+' textos, '+limits().maxWordsPerText.toLocaleString('pt-BR')+' palavras por texto e '+limits().maxTotalWords.toLocaleString('pt-BR')+' no total. Seu texto será guardado '+(context.identity==='guest'?'neste navegador.':'na sua conta e neste navegador.')+' Evite dados pessoais ou confidenciais.</p><form data-place-form="new" class="fields"><label class="field"><span>Título</span><input class="input" name="title" maxlength="80" placeholder="Ex.: Discurso"></label><label class="field"><span>Texto original</span><textarea name="source" rows="8" maxlength="12000" required placeholder="Cole o conteúdo aqui..."></textarea></label><label class="field"><span>Método</span><select name="mode"><option value="adaptive">Adaptativo · recomendado</option><option value="classic">Clássico · cumulativo</option></select></label><p class="muted small">Adaptativo: blocos, lacunas, iniciais e recuperação livre. Clássico: acumula as frases sem pistas. Ambos treinam a reprodução integral sem consulta. A tolerância inicial é de 5% de erro e pode ser ajustada a qualquer momento.</p><button type="submit" class="btn primary" '+(docs.length>=limits().maxTexts?'disabled':'')+'>Processar e começar</button>'+status+'</form></section><section class="surface stack"><h2>Meus textos <span class="tag">'+docs.length+'/'+limits().maxTexts+'</span></h2>'+(docs.length?docs.map(([id,{doc:d}])=>{const p=makePlan(d.source,d.mode),done=d.cursor===p.steps.length;return '<article class="place-list-item"><div class="stack"><h3>'+esc(d.title)+'</h3><p class="muted small">'+p.count+' palavras · '+modeName(d)+' · '+(done?'Teste integral concluído':d.cursor+' de '+p.steps.length+' etapas')+'</p>'+progress(d.cursor,p.steps.length,'Etapas concluídas')+(d.due!==null?'<p class="small muted">Revisão: '+(d.due<=Date.now()?'disponível agora':date(d.due))+'</p>':'')+'</div><div class="actions">'+btn('Abrir','open',true,'data-id="'+esc(id)+'"')+btn('Editar texto','edit',false,'data-id="'+esc(id)+'"')+'</div></article>';}).join(''):'<p class="muted">Nenhum texto ainda. Cole um conteúdo para começar.</p>')+'</section></div>';
    } else {
      const p=makePlan(doc.source,doc.mode),target=targetFor(doc,p),done=!target;
      const overview='<div class="place-overview"><span class="tag">'+esc(modeName(doc))+'</span><span class="tag">'+p.count+' palavras</span><span class="tag">'+p.units.length+' trechos</span><span class="tag">Tolerância: '+maxErrorFor(doc)+'%</span></div>';
      const bar='<div class="stack"><div class="place-line"><strong>'+doc.cursor+' / '+p.steps.length+' etapas verificadas</strong><span class="muted small">'+Math.floor(doc.cursor/p.steps.length*100)+'% do percurso</span></div>'+progress(doc.cursor,p.steps.length,'Etapas verificadas')+'<p class="muted small">'+doc.attempts+' tentativas · '+(doc.last===null?'Sem avaliação ainda':'Última precisão: '+percent(doc.last)+' · '+evaluationName(doc.lastEvaluationMode||'strict')+(doc.lastApproval==='manual'?' · aceitação manual':doc.lastApproval==='tolerance'?' · dentro da tolerância':''))+'</p></div>';
      const settings='<section class="place-tolerance stack"><h3>Critério de aprovação</h3><form data-place-form="tolerance" class="fields"><label class="field"><span>Modo de avaliação</span><select name="evaluationMode" '+(pending?'disabled':'')+'>'+['strict','intelligent','flexible'].map(m=>'<option value="'+m+'" '+(evaluationModeFor(doc)===m?'selected':'')+'>'+evaluationName(m)+(m==='intelligent'?' · recomendado':'')+'</option>').join('')+'</select></label><p class="small muted">Rigoroso: grafia literal. Inteligente: ignora acentos e reduz a penalidade de prováveis erros de digitação para 10% de uma palavra. Flexível: aceita mais variações ortográficas, com peso reduzido. Omissões e acréscimos continuam com peso integral.</p><label class="field"><span>Erro máximo aceitável (%)</span><input class="input" name="maxError" type="number" min="0" max="99" step="1" inputmode="numeric" required value="'+maxErrorFor(doc)+'" '+(pending?'disabled':'')+'></label><p class="small muted">Precisão mínima: '+(100-maxErrorFor(doc))+'%. 0% exige ausência de penalidades no modo escolhido. Para correspondência literal, combine 0% com Rigoroso.</p><button class="btn ghost" type="submit" '+(pending?'disabled':'')+'>Salvar critérios</button>'+(pending?'<p class="small muted">Decida sobre a tentativa atual antes de mudar o critério.</p>':'')+'</form></section>';
      let body='';
      if(pending){
        const r=pending.result,d=pending.diff;
        const examples=d.examples.map(x=>'<li>'+(x.kind==='omitted'?'Omitida: <strong>'+esc(x.expected)+'</strong>':x.kind==='added'?'Acrescentada: <strong>'+esc(x.actual)+'</strong>':(x.kind==='minor'?'Possível erro ortográfico (peso '+percent(x.weight*100)+' da palavra): ':x.kind==='accent'?'Acentuação (sem penalidade): ':'Substituição: ')+'<strong>'+esc(x.expected)+'</strong> · resposta <strong>'+esc(x.actual)+'</strong>')+'</li>').join('');
        body='<section class="surface stack place-assessment"><p class="eyebrow">RESULTADO DA TENTATIVA</p><h2 id="place-stage" tabindex="-1">Você decide como continuar</h2><div class="place-score"><strong>'+percent(r.accuracy)+'</strong><span>'+evaluationName(r.evaluationMode)+' · mínimo '+r.minimum+'%</span></div><p>O resultado ficou abaixo do critério. Se a diferença foi uma digitação, pronúncia transcrita incorretamente ou variação irrelevante, você pode aceitá-la sem reiniciar a etapa.</p><p class="small muted">'+d.omitted+' omissão(ões) · '+d.added+' acréscimo(s) · '+d.replaced+' substituição(ões) · '+d.minor+' provável(is) erro(s) ortográfico(s) · '+d.accent+' diferença(s) de acentuação</p>'+(examples?'<ul class="place-differences">'+examples+'</ul>':'')+'<div class="stack">'+btn('Erro aceitável · avançar','accept-error',true)+btn('Confirmar erro · tentar novamente','retry-error')+btn('Revisar trecho','review-error')+'</div><p class="small muted">Aceitar mantém a precisão medida, não aplica penalidade ao percurso e conta como aprovação manual. Repetir mantém a etapa; revisar mostra o trecho de estudo.</p>'+status+'</section>';
      }else if(done){
        const due=doc.due<=Date.now();
        body='<div class="surface stack"><span class="tag">Teste integral aprovado</span><h2>'+ (doc.reviewLevel>=3?'Retenção reforçada':'Texto reproduzido corretamente')+'</h2><p>'+esc(doc.lastApproval==='manual'?'Teste concluído com aceitação manual de diferenças.':doc.lastApproval==='tolerance'?'Teste concluído dentro da tolerância configurada.':'Teste integral aprovado sem pistas do treinador.')+' A precisão medida continua no percurso. Isso registra o desempenho nesta tentativa, não memória permanente.</p><p class="muted">Revisões aprovadas: '+Math.max(0,doc.reviewLevel-1)+' · próxima revisão: '+date(doc.due)+'</p>'+(due?btn('Iniciar revisão sem pistas','review',true):'<p class="small muted">A revisão espaçada estará disponível no horário indicado. Volte à biblioteca para outros treinos.</p>')+status+'</div>';
      }else{
        const phase=doc.phase;const title=target.kind==='repair'?'Reforço direcionado':target.kind==='final'?'Teste do texto completo':target.kind==='link'?'Conecte os blocos':'Memorização cumulativa';
        const instruction=phase===0?'Leia o trecho em voz alta. Quando estiver pronto, retire o apoio.':phase===1?'Preencha mentalmente as lacunas e reproduza o trecho inteiro, digitando ou falando.':phase===2?'Use somente as iniciais para recuperar o texto.':'Reproduza todo o trecho de memória, digitando ou falando, sem consultar o original.';
        const range=target.kind==='final'?'Texto integral':'Trechos '+(target.from+1)+' a '+target.to;
        const showText=phase===0?target.text:phase<3?maskText(target.text,phase):'';
        body='<section class="surface stack"><div class="place-line"><span class="tag">'+esc(range)+'</span><span class="tag">'+esc(['Leitura','Lacunas','Iniciais','Sem pistas'][phase])+'</span></div><h2 tabindex="-1" id="place-stage">'+esc(title)+'</h2><p class="muted">'+esc(instruction)+'</p>'+(showText?'<div class="place-passage">'+esc(showText)+'</div>':'<div class="place-nohint"><strong>Texto oculto</strong><p class="small muted">Recupere a sequência completa de palavras.</p></div>')+
          (phase===0?'<div class="actions">'+btn('Estou pronto','read',true)+(typeof speechSynthesis!=='undefined'?btn('Ouvir trecho','speak'):'')+'</div>':'<form data-place-form="recall" class="fields">'+voiceMarkup()+'<label class="field"><span>Sua resposta</span><textarea name="answer" rows="'+(target.kind==='final'?10:5)+'" maxlength="24000" required spellcheck="false" autocomplete="off" autocapitalize="off" placeholder="Digite ou fale o que lembra..."></textarea></label><div class="actions"><button type="submit" class="btn primary">Conferir resposta</button>'+btn('Preciso estudar novamente','study')+'</div></form>')+status+'<p class="muted small">A precisão pondera as palavras conforme o modo selecionado e mantém a ordem. Maiúsculas e pontuação são ignoradas. Diferenças dentro da tolerância são aceitas. Você pode aceitar manualmente outras diferenças.</p></section>';
      }
      root.innerHTML='<div class="back actions">'+btn('Meus textos','back')+btn('Editar texto','edit')+'</div><div class="intro"><p class="eyebrow">JOHN PLACE · '+esc(modeName(doc))+'</p><h1>'+esc(doc.title)+'</h1><p>Uma etapa de cada vez. Seu progresso é salvo a cada ação concluída.</p></div>'+overview+'<div class="place-layout"><div class="stack">'+body+'</div><aside class="surface stack"><h2>Seu percurso</h2>' +bar+settings+'<p class="muted small">A porcentagem indica etapas concluídas, não uma estimativa da memória. O domínio exige o teste integral sem pistas.</p><details><summary>Como funciona</summary><p class="small muted">'+(doc.mode==='classic'?'Leia, esconda e reproduza. Cada nova etapa acrescenta um trecho ao anterior.':'Treine em blocos de até três trechos, reduza as pistas e conecte as transições. Diferenças abaixo do critério podem ser aceitas, repetidas ou revisadas.')+'</p></details>'+btn('Editar texto','edit')+btn('Excluir texto','delete')+'</aside></div>';
    }
    disposeVoice=mountVoice(root.querySelector('[data-place-form="recall"]'));
    if(focus){(root.querySelector('#place-stage')||root.querySelector('h1'))?.focus({preventScroll:true});}
  }
  root.addEventListener('input',event=>{
    if(editing&&event.target.closest('[data-place-form="edit"]')&&['title','source'].includes(event.target.name))editing[event.target.name]=event.target.value;
  });
  root.addEventListener('submit',event=>{
    const form=event.target.closest('[data-place-form]');if(!form)return;event.preventDefault();
    const values=Object.fromEntries(new FormData(form));
    try{
      if(form.dataset.placeForm==='new'){
        const doc=newDoc(values.title,values.source,values.mode);const id=crypto.randomUUID();assertQuota(id,doc);activeId=id;save(doc);context.track?.('johnplace_started','john-place');show('Texto organizado. Comece pela leitura.',false,true);
      }else if(form.dataset.placeForm==='edit'){
        if(!editing)return;
        const current=get().library.texts?.[editing.id]?.doc;
        if(!current||current.source!==editing.originalSource||current.title!==editing.originalTitle)throw Error('Este texto foi alterado ou excluído em outra sessão. Copie suas alterações antes de cancelar e reabra a versão atual.');
        const next=editDoc(current,values.title,values.source);
        const lost=current.cursor-next.cursor;
        const invalidated=next.due!==current.due||next.reviewLevel!==current.reviewLevel;
        if((lost>0||invalidated)&&!window.confirm('Esta edição exige revisar o percurso. '+Math.max(0,lost)+' etapa(s) anteriormente concluída(s) serão refeitas'+(invalidated?' e as revisões agendadas serão reiniciadas':'')+'. Salvar mesmo assim?'))return;
        assertQuota(editing.id,next);activeId=editing.id;save(next);editing=null;
        show(lost>0||invalidated?'Texto atualizado. As etapas iniciais ainda válidas foram mantidas. Retome o treino para validar a nova versão.':'Texto atualizado. Continue seu treino.',false,true);
      }else if(form.dataset.placeForm==='tolerance'){
        const doc=item();if(!doc||pending)return;
        const answer=root.querySelector('[name="answer"]');
        if(answer?.readOnly)throw Error('Pause ou finalize a fala antes de ajustar a tolerância.');
        const draft=answer?.value;
        const next=configureTolerance(doc,Number(values.maxError),Date.now(),values.evaluationMode);
        save(next);show('Critérios salvos: '+evaluationName(next.evaluationMode)+' · '+next.maxError+'% de erro aceitável.',false,true);
        if(draft!==undefined){const field=root.querySelector('[name="answer"]');if(field)field.value=draft;}
      }else if(form.dataset.placeForm==='recall'){
        const doc=item();if(!doc||doc.phase===0||pending||form.elements.answer.readOnly)return;
        const result=assessRecall(doc,values.answer);
        if(!result.approved){
          pending={id:activeId,updated:doc.updated,answer:values.answer,result,diff:result.differences};
          show('',false,true);return;
        }
        const {next}=submitRecall(doc,values.answer);save(next);context.track?.('johnplace_completed','john-place');
        const message=result.exact?(doc.phase===3?'Recuperação correta. Avance para a próxima etapa.':'Resposta correta. Agora com menos apoio.'):'Aprovado com '+percent(result.accuracy)+' de precisão (mínimo '+result.minimum+'%). Diferenças dentro da tolerância. Próxima fase liberada.';
        show(message,false,true);
      }
    }catch(e){const status=root.querySelector('#place-feedback');if(status){status.textContent=e.message;status.classList.add('error');}}
  });
  root.addEventListener('click',event=>{
    const control=event.target.closest('[data-place-action]');if(!control)return;
    const action=control.dataset.placeAction,doc=item();
    if(action!=='speak'&&typeof speechSynthesis!=='undefined'){try{speechSynthesis.cancel();}catch{}}
    try{
      if(['accept-error','retry-error','review-error'].includes(action)){
        if(!pending||!doc||pending.id!==activeId||pending.updated!==doc.updated){pending=null;show('A etapa foi alterada. Faça uma nova tentativa.',true,true);return;}
        const decision=action==='accept-error'?'accept':action==='retry-error'?'retry':'review';
        const {next,result}=submitRecall(doc,pending.answer,Date.now(),decision);
        pending=null;save(next);if(decision==='accept')context.track?.('johnplace_completed','john-place');
        show(decision==='accept'?'Erro aceito. Precisão medida: '+percent(result.accuracy)+'. Próxima fase liberada.':decision==='retry'?'Repita a mesma etapa sem voltar na leitura.':'Revise o trecho e tente novamente.',false,true);
        return;
      }
      if(action==='edit'){pending=null;
        const id=control.dataset.id||activeId;
        const selected=get().library.texts?.[id]?.doc;
        if(!selected)return;
        editing={id,title:selected.title,source:selected.source,originalTitle:selected.title,originalSource:selected.source,returnId:activeId};
        activeId=id;show('',false,true);root.querySelector('[name="source"]')?.focus({preventScroll:true});return;
      }
      if(action==='cancel-edit'){
        if(!editing)return;
        if((editing.title!==editing.originalTitle||editing.source!==editing.originalSource)&&!window.confirm('Descartar as alterações não salvas?'))return;
        activeId=editing.returnId;editing=null;show('',false,true);return;
      }
      if(action==='open'){pending=null;activeId=control.dataset.id;context.track?.('johnplace_started','john-place');show('',false,true);}
      if(action==='back'){pending=null;activeId=null;show('',false,true);}
      if(!doc)return;
      if(action==='read'){save(advanceRead(doc));show('',false,true);root.querySelector('[name="answer"]')?.focus({preventScroll:true});}
      if(action==='study'){save({...doc,phase:0,reviewLevel:doc.phase===3&&doc.due!==null?Math.max(0,doc.reviewLevel-1):doc.reviewLevel,updated:Date.now()});show('Estude novamente; esta consulta não conta como recuperação independente.',false,true);}
      if(action==='review'&&doc.due<=Date.now()){save(beginReview(doc));show('Reproduza o texto integral, sem pistas.',false,true);}
      if(action==='delete'&&window.confirm('Excluir este texto e seu progresso? Esta ação não pode ser desfeita.')){pending=null;save(null);activeId=null;show('Texto excluído.',false,true);}
      if(action==='speak'&&doc.phase===0&&typeof speechSynthesis!=='undefined'){const text=targetFor(doc,makePlan(doc.source,doc.mode)).text;speechSynthesis.cancel();const utterance=new SpeechSynthesisUtterance(text);utterance.lang='pt-BR';utterance.rate=.9;const voice=speechSynthesis.getVoices().find(v=>v.lang.toLowerCase().startsWith('pt')&&v.localService);if(!voice){show('Nenhuma voz portuguesa local disponível neste dispositivo.',true);return;}utterance.voice=voice;speechSynthesis.speak(utterance);}
    }catch(e){show(e.message,true);}
  });
  show(feedback,error);
}
