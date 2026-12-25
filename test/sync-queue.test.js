// PV-13: testes sinteticos da fila de sincronizacao (sem rede, sem producao).
// O servidor falso reproduz o contrato de api/data.js: textChange acima da
// cota Grátis (2 textos) -> 409 code quota_exceeded; exclusao sempre ok;
// operation_id repetido e idempotente (200 sem reaplicar).
import test from 'node:test';
import assert from 'node:assert/strict';
import {completeFlushItem, enqueueChange, flushPayload, isQuotaError, markQuotaBlocked, nextFlushIndex, reconcileBlocked} from '../public/assets/sync-queue.js';

let seq = 0;
const makeId = () => 'op-' + (++seq);
const doc = (source, updated) => ({title: 'T', source, mode: 'adaptive', updated});
const text = (id, source, updated) => ({textChange: {id, updated, doc: source === null ? null : doc(source, updated)}});

function fakeServer(initialTexts = {}) {
  const state = {texts: structuredClone(initialTexts), events: [], reviews: {}, library: {}};
  const seen = new Set();
  const calls = [];
  let failure = null;
  return {
    state, calls,
    failNext(error) { failure = error; },
    async request(item) {
      calls.push(structuredClone(item));
      if (failure) { const error = failure; failure = null; throw error; }
      if (seen.has(item.id)) return {state};
      const change = item.textChange;
      if (change?.doc) {
        const active = Object.values(state.texts).filter(entry => entry.doc).length;
        const isNew = !state.texts[change.id]?.doc;
        if (isNew && active >= 2) {
          throw Object.assign(new Error('Limite do plano atingido.'), {status: 409, code: 'quota_exceeded'});
        }
      }
      seen.add(item.id);
      if (change) state.texts[change.id] = {updated: change.updated, doc: change.doc};
      if (item.event) state.events.push(item.event);
      if (item.reviews) Object.assign(state.reviews, item.reviews);
      if (item.library) Object.assign(state.library, item.library);
      return {state};
    }
  };
}

// Espelha o flush() de public/assets/app.js usando os mesmos helpers,
// incluindo a operacao em voo imutavel e a conclusao por identidade.
async function flush(pending, server, options, hooks) {
  for (;;) {
    const index = nextFlushIndex(pending, options);
    if (index < 0) return 'blocked';
    const item = pending[index];
    const inFlightId = item.id;
    hooks?.onSend?.(item, inFlightId);
    try {
      await server.request(flushPayload(item));
    } catch (error) {
      if (isQuotaError(error)) {
        markQuotaBlocked(item);
        if (reconcileBlocked(pending, makeId)) { options = undefined; continue; }
        return 'quota';
      }
      throw error;
    }
    completeFlushItem(pending, item);
    options = undefined;
  }
}

const tick = () => new Promise(resolve => setImmediate(resolve));

const fullServer = () => fakeServer({
  a: {updated: 1, doc: doc('um', 1)},
  b: {updated: 1, doc: doc('dois', 1)}
});

test('PV-13 repro: 409 na criacao + excluir o proprio rascunho drena a fila sem gravar o texto recusado', async () => {
  const server = fullServer();
  const pending = [];
  enqueueChange(pending, text('c', 'tres', 2), makeId);
  assert.equal(await flush(pending, server), 'quota');
  assert.equal(pending.length, 1);
  assert.equal(pending[0].quotaBlocked, true);
  assert.equal(pending[0].textChange.doc.source, 'tres'); // rascunho preservado
  const rejectedId = pending[0].id;

  enqueueChange(pending, text('c', null, 3), makeId);
  assert.equal(pending.length, 1); // substituiu, nao enfileirou atras
  assert.notEqual(pending[0].id, rejectedId); // novo operation_id
  assert.equal(pending[0].quotaBlocked, undefined);

  assert.equal(await flush(pending, server), 'blocked'); // fila vazia
  assert.equal(pending.length, 0);
  assert.equal(server.state.texts.c.doc, null); // texto recusado nunca gravado
  assert.equal(server.state.texts.a.doc.source, 'um');
  assert.equal(server.state.texts.b.doc.source, 'dois');
});

test('reduzir/editar o proprio texto rejeitado substitui a operacao e preserva outros pendentes', async () => {
  const server = fakeServer({a: {updated: 1, doc: doc('um', 1)}});
  // Servidor com 1 texto, mas a criacao de "b" e recusada por cota simulada
  // via falha injetada equivalente ao 409 real.
  const pending = [];
  enqueueChange(pending, text('b', 'texto grande demais', 2), makeId);
  server.failNext(Object.assign(new Error('quota'), {status: 409, code: 'quota_exceeded'}));
  assert.equal(await flush(pending, server), 'quota');
  const rejectedId = pending[0].id;

  enqueueChange(pending, {event: {id: 'ev-1'}}, makeId);
  enqueueChange(pending, {reviews: {'major:1': {box: 1}}}, makeId);
  enqueueChange(pending, text('b', 'curto', 3), makeId);

  assert.equal(pending.length, 3);
  assert.equal(pending[0].textChange.doc.source, 'curto'); // mesma posicao
  assert.notEqual(pending[0].id, rejectedId);
  assert.equal(pending[1].event.id, 'ev-1');
  assert.deepEqual(pending[2].reviews, {'major:1': {box: 1}});

  assert.equal(await flush(pending, server), 'blocked');
  assert.equal(pending.length, 0);
  assert.equal(server.state.texts.b.doc.source, 'curto');
  assert.equal(server.state.events.length, 1);
  assert.deepEqual(server.state.reviews, {'major:1': {box: 1}});
});

test('excluir outro texto libera espaco: so essa exclusao fura a fila e o bloqueio e reavaliado', async () => {
  const server = fullServer();
  const pending = [];
  enqueueChange(pending, text('c', 'tres', 2), makeId);
  assert.equal(await flush(pending, server), 'quota');
  enqueueChange(pending, {library: {places: ['sala']}}, makeId);
  enqueueChange(pending, text('a', null, 3), makeId);
  assert.equal(pending.length, 3);
  assert.equal(pending[2].quotaRelease, true);

  assert.equal(await flush(pending, server), 'blocked');
  assert.equal(pending.length, 0);
  // Ordem enviada: criacao recusada, exclusao de "a", criacao de "c", library.
  const sent = server.calls.map(call => call.textChange ? call.textChange.id + ':' + (call.textChange.doc ? 'doc' : 'del') : 'library');
  assert.deepEqual(sent, ['c:doc', 'a:del', 'c:doc', 'library']);
  assert.equal(server.state.texts.a.doc, null);
  assert.equal(server.state.texts.c.doc.source, 'tres');
  assert.deepEqual(server.state.library, {places: ['sala']});
});

test('401/503/CAS (409 sem code) nao marcam bloqueio nem substituem a operacao', async () => {
  for (const error of [
    Object.assign(new Error('sessao'), {status: 401}),
    Object.assign(new Error('indisponivel'), {status: 503}),
    Object.assign(new Error('mudou em outro dispositivo'), {status: 409}) // CAS: sem code
  ]) {
    const server = fullServer();
    const pending = [];
    enqueueChange(pending, text('c', 'tres', 2), makeId);
    const originalId = pending[0].id;
    server.failNext(error);
    await assert.rejects(flush(pending, server));
    assert.equal(pending.length, 1);
    assert.equal(pending[0].id, originalId);
    assert.equal(pending[0].quotaBlocked, undefined);
    // Editar o mesmo texto depois de erro generico apenas enfileira atras:
    // nada e descartado nem substituido sem rejeicao de cota conhecida.
    enqueueChange(pending, text('c', null, 3), makeId);
    assert.equal(pending.length, 2);
    assert.equal(pending[0].id, originalId);
    assert.equal(pending[0].textChange.doc.source, 'tres');
  }
});

test('conflito nao resolvido nao entra em loop: flush repetido nao reenvia o item bloqueado', async () => {
  const server = fullServer();
  const pending = [];
  enqueueChange(pending, text('c', 'tres', 2), makeId);
  assert.equal(await flush(pending, server), 'quota');
  assert.equal(server.calls.length, 1);
  for (let i = 0; i < 5; i++) assert.equal(await flush(pending, server), 'blocked');
  assert.equal(server.calls.length, 1); // nenhum reenvio
  assert.equal(pending.length, 1);
  assert.equal(pending[0].textChange.doc.source, 'tres'); // rascunho intacto
  // Retry explicito reavalia uma unica vez e volta a parar no 409.
  assert.equal(await flush(pending, server, {retryBlocked: true}), 'quota');
  assert.equal(server.calls.length, 2);
  assert.equal(await flush(pending, server), 'blocked');
  assert.equal(server.calls.length, 2);
});

test('operacoes nao relacionadas atras do bloqueio sao preservadas e nao promovidas', async () => {
  const server = fullServer();
  const pending = [];
  enqueueChange(pending, text('c', 'tres', 2), makeId);
  assert.equal(await flush(pending, server), 'quota');
  enqueueChange(pending, {event: {id: 'ev-9'}}, makeId);
  enqueueChange(pending, {reviews: {'study:x': {box: 2}}}, makeId);
  enqueueChange(pending, {library: {major: {'01': {word: 'sol', hint: ''}}}}, makeId);
  enqueueChange(pending, text('d', 'quatro', 2), makeId); // outro texto, sem exclusao
  assert.equal(await flush(pending, server), 'blocked');
  assert.equal(server.calls.length, 1); // nada atras do bloqueio foi promovido
  assert.equal(pending.length, 5);
  // Resolver excluindo o rascunho drena o restante na ordem, exceto "d",
  // que tambem nao cabe (servidor segue com 2 textos) e bloqueia por sua vez.
  enqueueChange(pending, text('c', null, 3), makeId);
  assert.equal(await flush(pending, server), 'quota');
  assert.equal(server.state.texts.c.doc, null);
  assert.equal(server.state.events.length, 1);
  assert.deepEqual(server.state.reviews, {'study:x': {box: 2}});
  assert.deepEqual(server.state.library, {major: {'01': {word: 'sol', hint: ''}}});
  assert.equal(pending.length, 1);
  assert.equal(pending[0].textChange.id, 'd');
  assert.equal(pending[0].quotaBlocked, true);
});

test('edicao antiga do mesmo texto atras do bloqueio nao recria texto excluido; outros campos preservados', async () => {
  const server = fullServer();
  const pending = [];
  enqueueChange(pending, text('c', 'tres', 2), makeId);
  // Edicao enfileirada antes de o 409 ser conhecido fica atras do bloqueio.
  enqueueChange(pending, {...text('c', 'tres editado', 3), reviews: {'major:2': {box: 3}}}, makeId);
  assert.equal(await flush(pending, server), 'quota');
  enqueueChange(pending, text('c', null, 4), makeId);
  assert.equal(pending.length, 2);
  assert.equal(pending[0].textChange.doc, null);
  assert.equal(pending[1].textChange, undefined); // textChange antigo substituido
  assert.deepEqual(pending[1].reviews, {'major:2': {box: 3}}); // resto preservado
  assert.equal(await flush(pending, server), 'blocked');
  assert.equal(pending.length, 0);
  assert.equal(server.state.texts.c.doc, null);
  assert.deepEqual(server.state.reviews, {'major:2': {box: 3}});
});

test('payload nao carrega marcas internas e isQuotaError so aceita 409 quota_exceeded', () => {
  const item = {...text('c', 'tres', 2), id: 'op-x', quotaBlocked: true, quotaRelease: true};
  assert.deepEqual(Object.keys(flushPayload(item)).sort(), ['id', 'textChange']);
  assert.equal(isQuotaError({status: 409, code: 'quota_exceeded'}), true);
  assert.equal(isQuotaError({status: 409}), false);
  assert.equal(isQuotaError({status: 409, code: 'outro'}), false);
  assert.equal(isQuotaError({status: 401, code: 'quota_exceeded'}), false);
  assert.equal(isQuotaError(null), false);
});

test('corrida: excluir o rascunho com a criacao ainda em voo tambem drena a fila', async () => {
  const server = fullServer();
  const pending = [];
  enqueueChange(pending, text('c', 'tres', 2), makeId);
  enqueueChange(pending, text('c', null, 3), makeId); // antes do 409 chegar
  assert.equal(await flush(pending, server), 'blocked');
  assert.equal(pending.length, 0);
  assert.equal(server.state.texts.c.doc, null);
  assert.equal(server.calls.length, 2); // criacao recusada + exclusao
});

test('corrida: reduzir com a operacao em voo substitui e sincroniza', async () => {
  const server = fakeServer({a: {updated: 1, doc: doc('um', 1)}});
  const pending = [];
  enqueueChange(pending, text('b', 'grande demais', 2), makeId);
  enqueueChange(pending, text('b', 'curto', 3), makeId);
  server.failNext(Object.assign(new Error('quota'), {status: 409, code: 'quota_exceeded'}));
  assert.equal(await flush(pending, server), 'blocked');
  assert.equal(pending.length, 0);
  assert.equal(server.state.texts.b.doc.source, 'curto');
});

test('M134-A: excluir outro texto durante o POST, antes do 409, libera espaco e drena a fila', async () => {
  const server = fullServer();
  const pending = [];
  enqueueChange(pending, text('c', 'tres', 2), makeId);
  let releaseRequest;
  const gate = new Promise(resolve => { releaseRequest = resolve; });
  const original = server.request.bind(server);
  let first = true;
  server.request = async item => {
    if (first) { first = false; await gate; }
    return original(item);
  };
  const flushing = flush(pending, server);
  await tick();
  // Exclusao legitima com a criacao em voo: bloqueio ainda desconhecido,
  // entao entra sem quotaRelease.
  enqueueChange(pending, text('a', null, 3), makeId);
  assert.equal(pending.length, 2);
  assert.equal(pending[1].quotaRelease, undefined);
  releaseRequest();
  assert.equal(await flushing, 'blocked'); // fila drenada
  assert.equal(pending.length, 0);
  const sent = server.calls.map(call => call.textChange.id + ':' + (call.textChange.doc ? 'doc' : 'del'));
  assert.deepEqual(sent, ['c:doc', 'a:del', 'c:doc']);
  assert.equal(server.state.texts.a.doc, null);
  assert.equal(server.state.texts.c.doc.source, 'tres');
});

test('M134-B: excluir o rascunho durante retry em voo nao perde a exclusao', async () => {
  const server = fullServer();
  const pending = [];
  enqueueChange(pending, text('c', 'tres', 2), makeId);
  assert.equal(await flush(pending, server), 'quota');
  const blockedId = pending[0].id;
  // Segundo dispositivo libera espaco; retry explicito entra em voo.
  server.state.texts.b = {updated: 3, doc: null};
  let releaseRequest;
  const gate = new Promise(resolve => { releaseRequest = resolve; });
  const original = server.request.bind(server);
  let first = true;
  server.request = async item => {
    if (first) { first = false; await gate; }
    return original(item);
  };
  let inFlightId = null;
  const flushing = flush(pending, server, {retryBlocked: true}, {onSend: (item, id) => { inFlightId = id; }});
  await tick();
  assert.equal(inFlightId, blockedId);
  // Usuario exclui o rascunho com o retry em voo: a operacao enviada e
  // imutavel, a exclusao entra atras com novo operation_id.
  enqueueChange(pending, text('c', null, 4), makeId, {inFlightId});
  assert.equal(pending.length, 2);
  assert.equal(pending[0].id, blockedId);
  assert.equal(pending[0].textChange.doc.source, 'tres');
  assert.notEqual(pending[1].id, blockedId);
  releaseRequest();
  assert.equal(await flushing, 'blocked'); // fila drenada
  assert.equal(pending.length, 0);
  const sent = server.calls.map(call => call.textChange.id + ':' + (call.textChange.doc ? 'doc' : 'del'));
  assert.deepEqual(sent, ['c:doc', 'c:doc', 'c:del']);
  assert.equal(server.state.texts.c.doc, null); // exclusao enviada e aplicada
});

test('M134-B variante: retry em voo volta 409 e a exclusao enfileirada reconcilia sem duplicar id', async () => {
  const server = fullServer();
  const pending = [];
  enqueueChange(pending, text('c', 'tres', 2), makeId);
  assert.equal(await flush(pending, server), 'quota');
  let releaseRequest;
  const gate = new Promise(resolve => { releaseRequest = resolve; });
  const original = server.request.bind(server);
  let first = true;
  server.request = async item => {
    if (first) { first = false; await gate; }
    return original(item);
  };
  let inFlightId = null;
  const flushing = flush(pending, server, {retryBlocked: true}, {onSend: (item, id) => { inFlightId = id; }});
  await tick();
  enqueueChange(pending, {...text('c', null, 4), event: {id: 'ev-del'}}, makeId, {inFlightId});
  assert.equal(pending.length, 2);
  releaseRequest();
  assert.equal(await flushing, 'blocked');
  assert.equal(pending.length, 0);
  assert.equal(server.state.texts.c.doc, null);
  assert.equal(server.state.events.length, 1);
  const ids = server.calls.map(call => call.id);
  assert.equal(new Set(ids).size, ids.length - 1); // so o retry repete o id bloqueado; residual tem id novo
});
