import test from 'node:test';
import assert from 'node:assert/strict';
import {
  analyticsConfig, analyticsDay, cleanClientEvents, recordClientEvents,
  recordServerEvent, subjectHash
} from '../api/_analytics.js';
import {LEGAL, SUPPORT_EMAIL, TERMS_VERSION} from '../public/assets/legal.js';

const env = {
  MNEMOLUME_ANALYTICS_ENABLED: 'true',
  MNEMOLUME_ANALYTICS_HMAC_KEY: 'x'.repeat(40),
  MNEMOLUME_ANALYTICS_SCOPE: 'pilot-test'
};
const userId = '123e4567-e89b-42d3-a456-426614174000';

function fakeSql({consent = true} = {}) {
  const calls = [];
  const sql = (strings, ...values) => {
    const text = strings.join('?');
    calls.push({text, values});
    if (text.includes('mnemonix_analytics_consents') && text.trimStart().startsWith('SELECT')) {
      return Promise.resolve([{enabled: consent}]);
    }
    return Promise.resolve([]);
  };
  sql.query = text => ({text, values: []});
  sql.transaction = statements => {
    calls.push({transaction: statements.length});
    return Promise.resolve([]);
  };
  sql.calls = calls;
  return sql;
}

test('analytics is off by default and requires dedicated HMAC key + scope', () => {
  assert.equal(analyticsConfig({}).enabled, false);
  assert.equal(analyticsConfig({MNEMOLUME_ANALYTICS_ENABLED: 'true'}).enabled, false);
  assert.equal(analyticsConfig(env).enabled, true);
});

test('subject is stable HMAC pseudonym, not raw account id', () => {
  const config = analyticsConfig(env);
  const subject = subjectHash(userId, config);
  assert.match(subject, /^[a-f0-9]{64}$/);
  assert.equal(subject, subjectHash(userId, config));
  assert.notEqual(subject, userId);
});

test('client allowlist rejects PII, server events, routes with tokens and extra fields', () => {
  assert.equal(cleanClientEvents({events: [{name: 'page_view', route: 'inicio', email: 'a@b.com'}]}), null);
  assert.equal(cleanClientEvents({events: [{name: 'email_verified'}]}), null);
  assert.equal(cleanClientEvents({events: [{name: 'page_view', route: 'auth/reset/token'}]}), null);
  assert.deepEqual(
    cleanClientEvents({events: [{name: 'training_completed', module: 'major'}]}),
    [{name: 'training_completed', module: 'major', route: null, eventId: null}]
  );
});

test('disabled analytics performs no database work', async () => {
  const sql = fakeSql();
  assert.equal(await recordServerEvent(sql, {name: 'login_success', userId}, {}), false);
  assert.equal(sql.calls.length, 0);
});

test('signup mail accepted is aggregate-only and does not claim a person', async () => {
  const sql = fakeSql();
  assert.equal(await recordServerEvent(sql, {name: 'signup_mail_accepted', aggregate: true}, env), true);
  assert.ok(sql.calls.some(call => call.transaction >= 3));
});

test('account events require specific consent', async () => {
  const sql = fakeSql({consent: false});
  assert.equal(await recordServerEvent(sql, {name: 'login_success', userId}, env), false);
});

test('first_sync and training day use dedupe markers', async () => {
  const sql = fakeSql();
  assert.equal(await recordServerEvent(sql, {name: 'first_sync', userId}, env), true);
  assert.equal(await recordServerEvent(sql, {name: 'training_activity_day', userId, module: 'major'}, env), true);
});

test('visitor page view is aggregate and account training creates activity marker', async () => {
  const sql = fakeSql();
  const events = cleanClientEvents({events: [
    {name: 'page_view', route: 'inicio'},
    {name: 'training_completed', module: 'john-place', eventId: userId}
  ]});
  assert.equal(await recordClientEvents(sql, events, userId, env), true);
});

test('analytics day uses America/Bahia civil date', () => {
  assert.equal(analyticsDay(new Date('2026-12-22T02:30:00Z')), '2026-12-21');
});

test('legal/support base is explicit about temporary contact and pending commercial terms', () => {
  assert.equal(SUPPORT_EMAIL, 'mnemolumeapp@gmail.com');
  assert.equal(TERMS_VERSION, '2026-12-22.1');
  assert.match(JSON.stringify(LEGAL), /rascunho/i);
  assert.match(JSON.stringify(LEGAL), /desligado por padrão/i);
  assert.doesNotMatch(JSON.stringify(LEGAL), /CNPJ\s*\d/);
});
