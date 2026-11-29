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
