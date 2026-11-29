import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createSpeechSession,readSpeechResults,speechConstructor,speechError} from '../public/assets/place-voice.js';
import {recallDifferences} from '../public/assets/place-engine.js';

const part=(transcript,isFinal=true)=>Object.assign([{transcript}],{isFinal});
function fixture(){
  const updates=[],instances=[],timers=new Map();let next=0;
  class Fake {
    processLocally=false;
    constructor(){instances.push(this);}
    start(){this.started=true;}
    stop(){this.stopped=true;}
    abort(){this.aborted=true;}
  }
  const session=createSpeechSession(Fake,s=>updates.push(s),{
    schedule:fn=>{timers.set(++next,fn);return next;},cancel:id=>timers.delete(id)
  });
  return {session,instances,updates,timers,last:()=>updates.at(-1)};
}
test('recognizer detection and interim results do not duplicate confirmed text',()=>{
  assert.equal(speechConstructor({webkitSpeechRecognition:123}),123);
  assert.deepEqual(readSpeechResults([part('Olá'),part('mundo',false)]),{final:'Olá',interim:'mundo'});
  assert.deepEqual(readSpeechResults([part('Olá'),part('mundo')]),{final:'Olá mundo',interim:''});
});
test('speech is initiated explicitly, pt-BR and local mode when selected',()=>{
  const f=fixture();assert.equal(f.instances.length,0);
  f.session.start('',true);const r=f.instances[0];assert.equal(r.lang,'pt-BR');assert.equal(r.continuous,true);assert.equal(r.processLocally,true);
  assert.equal(f.session.start(),false);r.onstart();assert.equal(f.last().state,'listening');
  r.onresult({results:[part('Olá'),part('mundo',false)]});assert.equal(f.last().text,'Olá');assert.equal(f.last().interim,'mundo');
  r.onresult({results:[part('Olá'),part('mundo')]});assert.equal(f.last().text,'Olá mundo');
  f.session.stop();assert.equal(r.stopped,true);r.onend();assert.equal(f.last().state,'paused');
  assert.equal(f.instances.length,1);f.session.start(f.last().text);const r2=f.instances[1];r2.onstart();r2.onresult({results:[part('novamente')]});
  assert.equal(f.last().text,'Olá mundo novamente');
});
test('denied permission stops capture, preserves prior answer and allows fallback',()=>{
  const f=fixture();f.session.start('texto anterior');const r=f.instances[0];r.onerror({error:'not-allowed'});r.onend();
  assert.equal(f.last().text,'texto anterior');assert.equal(f.last().state,'paused');assert.match(f.last().message,/negada/);assert.match(speechError('network'),/conexão/);
});
test('cancelled recognition ignores late events and timeout does not leave UI busy',()=>{
  const f=fixture();f.session.start('base');const r=f.instances[0];f.session.interrupt();assert.equal(r.aborted,true);assert.equal(f.last().state,'paused');
  r.onresult({results:[part('stale')]});assert.equal(f.last().text,'base');
  f.session.start('base');const timeout=[...f.timers.values()][0];timeout();assert.equal(f.last().state,'paused');assert.equal(f.session.busy(),false);
});
test('unavailable browser does not fabricate transcription',()=>{
  let last;const s=createSpeechSession(null,x=>last=x);assert.equal(s.start(),false);assert.match(last.message,/indisponível/);
});
test('word alignment identifies omitted, added and substituted words',()=>{
  assert.equal(recallDifferences('bom dia a todos','bom dia todos').omitted,1);
  assert.equal(recallDifferences('bom dia','bom dia dia').added,1);
  assert.equal(recallDifferences('bom dia','boa dia').replaced,1);
  const d=recallDifferences('Olá, mundo!','olá mundo');assert.equal(d.omitted+d.added+d.replaced,0);
});

test('service startup without words warns at 8s and stops at 12s',()=>{
  const f=fixture();f.session.start('texto anterior');const r=f.instances[0];r.onstart();r.onaudiostart();r.onspeechstart();
  assert.equal(f.last().observed,false);assert.equal(f.last().confirmedWords,0);
  const tick=()=>{const [id,fn]=[...f.timers.entries()][0];f.timers.delete(id);fn();};
  tick();assert.match(f.last().message,/8 segundos/);assert.equal(f.last().warning,true);
  tick();assert.equal(r.stopped,true);r.onend();
  assert.equal(f.last().state,'paused');assert.equal(f.last().text,'texto anterior');assert.match(f.last().message,/nenhuma palavra/i);
});
test('real interim text updates immediately; duplicate results do not reset inactivity',()=>{
  const f=fixture();f.session.start();const r=f.instances[0];r.onstart();
  r.onresult({results:[part('uma frase',false)]});assert.equal(f.last().observed,true);assert.equal(f.last().interimWords,2);
  const timer=[...f.timers.keys()][0];r.onresult({results:[part('uma frase',false)]});assert.equal([...f.timers.keys()][0],timer);
  r.onresult({results:[part('uma frase nova',false)]});assert.notEqual([...f.timers.keys()][0],timer);
  f.session.stop();r.onend();assert.equal(f.last().text,'uma frase nova');assert.equal(f.last().provisional,true);
});
test('short phrases mode and stop timeout preserve provisional words',()=>{
  const f=fixture();f.session.start('começo',false,true);const r=f.instances[0];assert.equal(r.continuous,false);r.onstart();
  r.onresult({results:[part('meio'),part('fim',false)]});f.session.stop();
  const [id,fn]=[...f.timers.entries()][0];f.timers.delete(id);fn();
  assert.equal(f.last().state,'paused');assert.equal(f.last().text,'começo meio fim');assert.equal(f.last().provisional,true);
});
test('warning clears when new recognized words arrive',()=>{
  const f=fixture();f.session.start();const r=f.instances[0];r.onstart();const [id,fn]=[...f.timers.entries()][0];f.timers.delete(id);fn();
  assert.equal(f.last().warning,true);r.onresult({results:[part('agora sim')]});assert.equal(f.last().warning,false);assert.equal(f.last().confirmedWords,2);
  r.onend();assert.equal(f.last().text,'agora sim');assert.equal(f.timers.size,0);
});
