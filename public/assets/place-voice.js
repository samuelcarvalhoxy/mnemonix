// SpeechRecognition is a browser service; the app never uploads or stores audio.
export const speechConstructor = win => win.SpeechRecognition || win.webkitSpeechRecognition;
export const joinSpeech = (...parts) => parts.map(x=>String(x||'').trim()).filter(Boolean).join(' ');
export function readSpeechResults(results){
  const final=[], interim=[];
  for(let i=0;i<results.length;i++){
    const result=results[i], text=result[0]?.transcript||'';
    (result.isFinal?final:interim).push(text);
  }
  return {final:joinSpeech(...final),interim:joinSpeech(...interim)};
}
export const speechError = code => ({
  'not-allowed':'Permissão de microfone negada. Libere o microfone nas configurações do navegador ou digite a resposta.',
  'service-not-allowed':'O navegador bloqueou o serviço de reconhecimento. Tente outro navegador ou digite.',
  'audio-capture':'Não foi possível acessar o microfone. Verifique o dispositivo e tente novamente.',
  'network':'O serviço de fala está indisponível ou sem conexão. Retome quando possível ou digite.',
  'no-speech':'Nenhuma fala detectada. Toque em Retomar e fale perto do microfone.',
  'language-not-supported':'O reconhecimento em português brasileiro não está disponível neste serviço. Use a digitação ou outro navegador.',
  'aborted':'Reconhecimento interrompido. Você pode retomar.'
}[code]||'Não foi possível reconhecer a fala. Retome ou use a digitação.');

// A session owns only its own recognition object. Late events after cancellation are ignored.
export function createSpeechSession(Recognition,onChange,{schedule=setTimeout,cancel=clearTimeout}={}){
  let recognizer=null, timer=null, generation=0, state='idle', text='', interim='', message='', base='', failed=false;
  const notify=()=>onChange({state,text,interim,message});
  const clear=()=>{if(timer!==null){cancel(timer);timer=null;}};
  const busy=()=>['starting','listening','stopping'].includes(state);
  function abort(){
    const previous=recognizer;generation++;recognizer=null;clear();state='idle';interim='';
    if(previous){try{previous.abort();}catch{}}
  }
  function start(initial='',local=false){
    if(busy())return false;
    if(!Recognition){message='Reconhecimento de voz indisponível neste navegador.';notify();return false;}
    const token=++generation;const valid=()=>generation===token;
    base=String(initial||'');text=base;interim='';failed=false;state='starting';message='Aguardando o microfone…';notify();
    try{
      const r=new Recognition();recognizer=r;
      r.lang='pt-BR';r.continuous=true;r.interimResults=true;r.maxAlternatives=1;
      if(local){if(!('processLocally' in r))throw Error('local');r.processLocally=true;}
      r.onstart=()=>{if(!valid()||state!=='starting')return;clear();state='listening';message='Ouvindo sua fala…';notify();};
      r.onresult=e=>{if(!valid()||!busy())return;const result=readSpeechResults(e.results);text=joinSpeech(base,result.final);interim=result.interim;notify();};
      r.onerror=e=>{if(!valid())return;failed=true;message=speechError(e.error);interim='';notify();if(state!=='stopping')stop();};
      r.onend=()=>{if(!valid())return;generation++;recognizer=null;clear();state='paused';if(!failed)message=interim?'Sessão encerrada. Parte não confirmada pelo navegador foi descartada. Revise a transcrição ou retome.':'Reconhecimento pausado. Retome ou revise a transcrição e confira a resposta.';interim='';notify();};
      timer=schedule(()=>{if(!valid())return;abort();state='paused';message='O microfone não iniciou. Verifique as permissões ou tente novamente.';notify();},12000);
      r.start();return true;
    }catch{abort();state='paused';message=local?'Reconhecimento local indisponível. Escolha outro modo ou digite.':'Não foi possível iniciar o microfone. Tente novamente ou digite.';notify();return false;}
  }
  function stop(){
    if(!busy()||state==='stopping')return;
    state='stopping';if(!failed)message='Finalizando a transcrição…';notify();clear();
    const token=generation;timer=schedule(()=>{if(generation!==token)return;abort();state='paused';if(!failed)message='Reconhecimento encerrado. Revise o texto antes de avaliar.';notify();},3500);
    try{recognizer?.stop();}catch{abort();state='paused';if(!failed)message='Reconhecimento interrompido. Revise ou retome.';notify();}
  }
  function interrupt(){if(!busy())return;abort();state='paused';message='Reconhecimento pausado ao sair da tela. Revise a transcrição ou retome.';notify();}
  return {start,stop,abort,busy,interrupt};
}

export function voiceMarkup(){
  return '<section class="place-voice stack" aria-label="Resposta por voz"><div class="place-line"><strong>Responder por voz</strong><span class="tag">pt-BR</span></div><p class="small muted">Opcional. Ao iniciar, o navegador pode enviar áudio ao próprio serviço de reconhecimento. O MnemolumeApp não grava nem envia áudio ao seu servidor. Revise apenas erros da transcrição antes de avaliar.</p><div class="place-voice-local" hidden><label class="check"><input type="checkbox" data-voice-local><span>Usar reconhecimento local (sem enviar áudio ao serviço externo)</span></label></div><div class="actions"><button class="btn ghost" type="button" data-voice-start>Falar</button><button class="btn ghost" type="button" data-voice-stop hidden>Pausar</button><button class="btn ghost" type="button" data-voice-finish hidden>Finalizar fala</button></div><p class="small muted" data-voice-status role="status">Você também pode digitar normalmente.</p><p class="small muted place-voice-interim" data-voice-interim hidden></p></section>';
}
export function mountVoice(form,win=window){
  if(!form)return ()=>{};
  const Recognition=speechConstructor(win),answer=form.elements.answer;
  const start=form.querySelector('[data-voice-start]'),stop=form.querySelector('[data-voice-stop]'),finish=form.querySelector('[data-voice-finish]');
  const status=form.querySelector('[data-voice-status]'),interim=form.querySelector('[data-voice-interim]'),local=form.querySelector('[data-voice-local]'),localWrap=local.parentElement.parentElement;
  const submit=form.querySelector('[type=submit]');
  let disposed=false,started=false,finalizing=false;
  const session=createSpeechSession(Recognition,s=>{
    if(disposed||!form.isConnected)return;
    const busy=['starting','listening','stopping'].includes(s.state);
    answer.value=s.text.slice(0,24000);answer.readOnly=busy;
    start.disabled=busy||!Recognition;start.textContent=started?'Retomar fala':'Falar';
    stop.hidden=!busy;stop.disabled=s.state==='stopping';
    finish.hidden=!busy;finish.disabled=s.state==='stopping';
    submit.disabled=busy;local.disabled=busy;
    status.textContent=s.message;
    status.classList.toggle('voice-listening',s.state==='listening');
    interim.hidden=!s.interim;interim.textContent=s.interim?'Prévia: '+s.interim:'';
    if(s.state==='paused'&&finalizing){finalizing=false;status.textContent+=' Confira a transcrição e toque em Conferir resposta.';answer.focus({preventScroll:true});}
  });
  if(!Recognition||!win.isSecureContext){
    start.disabled=true;status.textContent='Reconhecimento de voz indisponível neste navegador. Digite a resposta ou tente um navegador compatível.';
  }else{
    // Only offer local mode when a pt-BR model is already available. Never install silently.
    if(typeof Recognition.available==='function'){
      Promise.resolve().then(()=>Recognition.available({langs:['pt-BR'],processLocally:true})).then(result=>{
        if(!disposed&&result==='available'){localWrap.hidden=false;if(!started)local.checked=true;}
      }).catch(()=>{});
    }
    start.addEventListener('click',()=>{
      if(session.busy())return;
      if(typeof win.speechSynthesis!=='undefined')win.speechSynthesis.cancel();
      finalizing=false;started=true;session.start(answer.value,local.checked);
    });
    stop.addEventListener('click',()=>session.stop());
    finish.addEventListener('click',()=>{finalizing=true;session.stop();});
  }
  const onHide=()=>{if(win.document.hidden&&session.busy())session.stop();};
  const onPageHide=()=>session.interrupt();
  win.document.addEventListener('visibilitychange',onHide);win.addEventListener('pagehide',onPageHide);
  return ()=>{disposed=true;session.abort();win.document.removeEventListener('visibilitychange',onHide);win.removeEventListener('pagehide',onPageHide);};
}
