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

// Keep service startup, actual results and inactivity separate. No audio is stored.
export const SPEECH_WARN_MS=8000, SPEECH_EMPTY_STOP_MS=12000, SPEECH_STALLED_STOP_MS=18000;
const countWords=value=>String(value||'').trim().split(/\s+/).filter(Boolean).length;
export function createSpeechSession(Recognition,onChange,{schedule=setTimeout,cancel=clearTimeout}={}){
  let recognizer=null, timer=null, watchdog=null, generation=0, state='idle', text='', interim='', message='', base='', failed=false;
  let confirmed='', observed=false, warning=false, audio=false, speech=false, provisional=false, lastSignature='';
  const notify=()=>onChange({state,text,interim,message,warning,observed,audio,speech,provisional,confirmedWords:countWords(confirmed),interimWords:countWords(interim)});
  const clear=()=>{if(timer!==null){cancel(timer);timer=null;}};
  const clearWatch=()=>{if(watchdog!==null){cancel(watchdog);watchdog=null;}};
  const busy=()=>['starting','listening','stopping'].includes(state);
  function preservePreview(){
    if(interim){text=joinSpeech(text,interim);provisional=true;interim='';}
  }
  function abort(){
    const previous=recognizer;generation++;recognizer=null;clear();clearWatch();state='idle';interim='';
    if(previous){try{previous.abort();}catch{}}
  }
  function endedMessage(){
    if(!observed)return 'Nenhuma palavra reconhecida nesta tentativa. Verifique o microfone, experimente Frases curtas ou digite.';
    return provisional?'Parte da transcrição não foi confirmada pelo navegador e foi preservada para sua revisão. Corrija antes de avaliar.':'Reconhecimento pausado. Retome a fala ou confira a resposta.';
  }
  function armWatch(){
    clearWatch();
    const token=generation;
    watchdog=schedule(()=>{
      watchdog=null;if(generation!==token||state!=='listening')return;
      warning=true;message=observed?'8 segundos sem novas palavras. Faça uma breve pausa ou retome em frases curtas.':speech?'8 segundos sem palavras reconhecidas, embora o navegador tenha detectado fala.':'8 segundos sem palavras reconhecidas. Verifique o microfone ou tente Frases curtas.';
      notify();
      watchdog=schedule(()=>{
        watchdog=null;if(generation!==token||state!=='listening')return;
        failed=true;message=observed?'Sessão pausada por falta de novas palavras. Sua transcrição foi preservada. Retome quando quiser.':'Sessão interrompida: nenhuma palavra reconhecida. Tente Frases curtas, outro microfone ou digite.';
        stop();
      },(observed?SPEECH_STALLED_STOP_MS:SPEECH_EMPTY_STOP_MS)-SPEECH_WARN_MS);
    },SPEECH_WARN_MS);
  }
  function start(initial='',local=false,shortPhrases=false){
    if(busy())return false;
    if(!Recognition){message='Reconhecimento de voz indisponível neste navegador.';notify();return false;}
    const token=++generation;const valid=()=>generation===token;
    base=String(initial||'');text=base;interim='';confirmed='';observed=false;warning=false;audio=false;speech=false;provisional=false;lastSignature='';failed=false;state='starting';message='Aguardando o serviço de reconhecimento…';notify();
    try{
      const r=new Recognition();recognizer=r;
      r.lang='pt-BR';r.continuous=!shortPhrases;r.interimResults=true;r.maxAlternatives=1;
      if(local){if(!('processLocally' in r))throw Error('local');r.processLocally=true;}
      r.onstart=()=>{if(!valid()||state!=='starting')return;clear();state='listening';message='Serviço iniciado. Aguardando as primeiras palavras…';armWatch();notify();};
      r.onaudiostart=()=>{if(!valid()||!busy())return;audio=true;if(!observed&&!warning&&state==='listening'){message='Captura de áudio iniciada. Ainda não há palavras reconhecidas.';notify();}};
      r.onspeechstart=()=>{if(!valid()||!busy())return;speech=true;if(!observed&&!warning&&state==='listening'){message='Fala detectada pelo navegador. Aguardando transcrição…';notify();}};
      r.onresult=e=>{
        if(!valid()||!busy())return;
        const result=readSpeechResults(e.results);
        confirmed=result.final;text=joinSpeech(base,confirmed);interim=result.interim;
        const signature=joinSpeech(confirmed,interim);
        if(signature&&signature!==lastSignature){
          observed=true;lastSignature=signature;warning=false;
          if(state==='listening'){message='Transcrevendo sua fala…';armWatch();}
        }
        notify();
      };
      r.onerror=e=>{if(!valid())return;failed=true;warning=true;message=speechError(e.error);notify();if(state!=='stopping')stop();};
      r.onend=()=>{
        if(!valid())return;
        generation++;recognizer=null;clear();clearWatch();state='paused';preservePreview();
        if(!failed)message=endedMessage();
        else if(provisional)message+=' Revise a transcrição provisória preservada.';
        if(!observed)warning=true;notify();
      };
      timer=schedule(()=>{if(!valid())return;abort();state='paused';warning=true;message='O reconhecimento não iniciou. Verifique as permissões ou tente novamente.';notify();},10000);
      r.start();return true;
    }catch{abort();state='paused';warning=true;message=local?'Reconhecimento local indisponível. Escolha outro modo ou digite.':'Não foi possível iniciar o microfone. Tente novamente ou digite.';notify();return false;}
  }
  function stop(){
    if(!busy()||state==='stopping')return;
    state='stopping';if(!failed)message='Finalizando a transcrição…';notify();clear();clearWatch();
    const token=generation;
    function fallback(){
      if(generation!==token)return;
      preservePreview();abort();state='paused';
      if(!failed)message=endedMessage();else if(provisional)message+=' Revise a transcrição provisória preservada.';
      if(!observed)warning=true;notify();
    }
    timer=schedule(fallback,3500);
    try{recognizer?.stop();}catch{fallback();}
  }
  function interrupt(){if(!busy())return;preservePreview();abort();state='paused';warning=!observed;message=observed?'Reconhecimento pausado ao sair da tela. Revise a transcrição ou retome.':'Reconhecimento interrompido sem palavras reconhecidas.';if(provisional)message+=' Revise o trecho provisório preservado.';notify();}
  return {start,stop,abort,busy,interrupt};
}

export function voiceMarkup(){
  return '<section class="place-voice stack" aria-label="Resposta por voz"><div class="place-line"><strong>Responder por voz</strong><span class="tag">pt-BR</span></div><p class="small muted">Opcional. Ao iniciar, o navegador pode enviar áudio ao próprio serviço de reconhecimento. O MnemolumeApp não grava nem envia áudio ao seu servidor. Revise apenas erros da transcrição antes de avaliar.</p><div class="place-voice-local" hidden><label class="check"><input type="checkbox" data-voice-local><span>Usar reconhecimento local (sem enviar áudio ao serviço externo)</span></label></div><label class="check"><input type="checkbox" data-voice-short><span>Frases curtas (alternativa se a fala contínua não funcionar)</span></label><div class="actions"><button class="btn ghost" type="button" data-voice-start>Falar</button><button class="btn ghost" type="button" data-voice-stop hidden>Pausar</button><button class="btn ghost" type="button" data-voice-finish hidden>Finalizar fala</button></div><p class="small muted" data-voice-status role="status">Você também pode digitar normalmente.</p><p class="small muted" data-voice-count hidden></p><p class="small muted place-voice-interim" data-voice-interim hidden></p></section>';
}
export function mountVoice(form,win=window){
  if(!form)return ()=>{};
  const Recognition=speechConstructor(win),answer=form.elements.answer;
  const start=form.querySelector('[data-voice-start]'),stop=form.querySelector('[data-voice-stop]'),finish=form.querySelector('[data-voice-finish]');
  const status=form.querySelector('[data-voice-status]'),interim=form.querySelector('[data-voice-interim]'),local=form.querySelector('[data-voice-local]'),localWrap=local.parentElement.parentElement;
  const submit=form.querySelector('[type=submit]'),short=form.querySelector('[data-voice-short]'),count=form.querySelector('[data-voice-count]');
  let disposed=false,started=false,finalizing=false;
  const session=createSpeechSession(Recognition,s=>{
    if(disposed||!form.isConnected)return;
    const busy=['starting','listening','stopping'].includes(s.state);
    answer.value=s.text.slice(0,24000);answer.readOnly=busy;
    start.disabled=busy||!Recognition;start.textContent=started?'Retomar fala':'Falar';
    stop.hidden=!busy;stop.disabled=s.state==='stopping';
    finish.hidden=!busy;finish.disabled=s.state==='stopping';
    submit.disabled=busy;local.disabled=busy;short.disabled=busy;
    status.textContent=s.message;
    status.classList.toggle('voice-listening',s.state==='listening'&&s.observed&&!s.warning);
    status.classList.toggle('error',s.warning);
    count.hidden=!started;count.textContent='Nesta sessão: '+s.confirmedWords+' palavra(s) confirmada(s)'+(s.interimWords?' · '+s.interimWords+' provisória(s)':'')+(s.provisional?' · trecho provisório preservado na resposta':'')+'.';
    interim.hidden=!s.interim;interim.textContent=s.interim?'Transcrição ao vivo (provisória): '+s.interim:'';
    if(s.state==='paused'&&finalizing){finalizing=false;if(s.text.trim()){status.textContent+=' Revise a resposta antes de conferir.';answer.focus({preventScroll:true});}}
  });
  if(!Recognition||!win.isSecureContext){
    start.disabled=true;status.textContent='Reconhecimento de voz indisponível neste navegador. Digite a resposta ou tente um navegador compatível.';
  }else{
    // PV-13/M142: never probe the native availability API automatically on mount.
    // In headless Chromium the native call crashes the renderer (try/catch
    // cannot contain it), breaking even the typed John Place flow. Local
    // recognition stays unoffered until a user-initiated, reliable discovery
    // path exists; online voice and typing are unaffected.
    localWrap.hidden=true;local.checked=false;
    start.addEventListener('click',()=>{
      if(session.busy())return;
      if(typeof win.speechSynthesis!=='undefined'){try{win.speechSynthesis.cancel();}catch{}}
      finalizing=false;started=true;session.start(answer.value,local.checked,short.checked);
    });
    stop.addEventListener('click',()=>session.stop());
    finish.addEventListener('click',()=>{finalizing=true;session.stop();});
  }
  const onHide=()=>{if(win.document.hidden&&session.busy())session.stop();};
  const onPageHide=()=>session.interrupt();
  win.document.addEventListener('visibilitychange',onHide);win.addEventListener('pagehide',onPageHide);
  return ()=>{disposed=true;session.abort();win.document.removeEventListener('visibilitychange',onHide);win.removeEventListener('pagehide',onPageHide);};
}
