import {test} from 'node:test';
import assert from 'node:assert/strict';
import {applyChange, clearAccountLocal, parseBackup} from '../public/assets/progress.js';
import {newDoc} from '../public/assets/place-engine.js';
import {emptyProgress} from '../public/assets/training.js';

const now = 1_800_000_000_000;
const eventId = '11111111-1111-4111-8111-111111111111';
const cardId = '22222222-2222-4222-8222-222222222222';
const textId = '33333333-3333-4333-8333-333333333333';

test('schemaVersion 3 backup round-trips progress, study cards and John Place texts', () => {
  const doc = newDoc('Abertura', 'Boa noite a todos e obrigado pela presença.', 'adaptive', now - 1000);
  const backup = parseBackup({
    schemaVersion: 3,
    exportedAt: new Date(now).toISOString(),
    state: {
      events: [{id: eventId, mode: 'major', correct: 4, total: 5, level: 1, seconds: 30, at: now - 500}],
      reviews: {'major:12': {box: 2, count: 3, at: now - 400, due: now + 1000}},
      library: {
        major: {'12': {word: 'Tina', hint: 'na porta'}},
        dominic: {'15': ['Albert Einstein', 'escrevendo']},
        places: ['Portão', 'Sala', 'Varanda'],
        study: [{id: cardId, front: 'Capital?', back: 'Curitiba'}],
        texts: {[textId]: {updated: doc.updated, doc}}
      },
      preferences: {offers: true},
      legacy: {totalSessions: 4, bestSequenceLength: 9, ignored: 'x'}
    }
  }, now);

  assert.equal(backup.kind, 'v3');
  assert.equal(backup.skipped, 0);
  assert.equal(backup.state.events.length, 1);
  assert.equal(backup.state.library.study[0].back, 'Curitiba');
  assert.equal(backup.state.library.texts[textId].doc.source, doc.source);
  assert.deepEqual(backup.state.legacy, {totalSessions: 4, bestSequenceLength: 9});
  assert.equal(backup.state.preferences.offers, false, 'backup must not import marketing consent');

  const restored = emptyProgress();
  applyChange(restored, {events: backup.state.events, reviews: backup.state.reviews, library: {
    major: backup.state.library.major,
    dominic: backup.state.library.dominic,
    places: backup.state.library.places,
    study: backup.state.library.study
  }, legacy: backup.state.legacy});
  applyChange(restored, {textChange: {id: textId, ...backup.state.library.texts[textId]}});
  applyChange(restored, {events: backup.state.events});
  assert.equal(restored.events.length, 1, 're-importing the same event is idempotent');
  assert.equal(restored.library.texts[textId].doc.title, 'Abertura');
  assert.equal(restored.legacy.totalSessions, 4);
});

test('legacy Sistema Maior backup remains importable', () => {
  const backup = parseBackup({items: [{numberValue: '12', customWord: 'Tina', imageHint: 'porta', masteryLevel: 3, reviewCount: 7, lastReviewedAt: new Date(now).toISOString()}]}, now);
  assert.equal(backup.kind, 'legacy');
  assert.deepEqual(backup.state.library.major['12'], {word: 'Tina', hint: 'porta'});
  assert.equal(backup.state.reviews['major:12'].count, 7);
});

test('invalid backup entries are skipped instead of trusted', () => {
  const backup = parseBackup({schemaVersion: 3, state: {
    events: [{id: 'bad', mode: 'major', correct: 1, total: 1, level: 1, seconds: 1, at: now}],
    reviews: {'bad key': {box: 1, count: 1, at: now, due: now}},
    library: {texts: {[textId]: {updated: now, doc: {title: 'x', source: '', mode: 'adaptive'}}}}
  }}, now);
  assert.equal(backup.state.events.length, 0);
  assert.deepEqual(backup.state.reviews, {});
  assert.deepEqual(backup.state.library.texts, {});
  assert.equal(backup.skipped, 3);
  assert.equal(parseBackup({schemaVersion: 99, state: {}}, now), null);
});

test('clearAccountLocal removes account copy and only discards pending when explicit', () => {
  const store = new Map([
    ['mnemonix_account_u1', JSON.stringify({events: []})],
    ['mnemonix_pending_u1', JSON.stringify([{id: eventId, event: {id: eventId}}])],
    ['mnemonix_local_v2', JSON.stringify({events: []})]
  ]);
  globalThis.localStorage = {
    getItem: key => store.get(key) ?? null,
    setItem: (key, value) => store.set(key, value),
    removeItem: key => store.delete(key)
  };
  try {
    assert.deepEqual(clearAccountLocal({id: 'u1'}), {pendingKept: 1});
    assert.equal(store.has('mnemonix_account_u1'), false);
    assert.equal(store.has('mnemonix_pending_u1'), true);
    assert.equal(store.has('mnemonix_local_v2'), true, 'guest progress is separate');
    assert.deepEqual(clearAccountLocal({id: 'u1'}, {discardPending: true}), {pendingKept: 0});
    assert.equal(store.has('mnemonix_pending_u1'), false);
  } finally {
    delete globalThis.localStorage;
  }
});
