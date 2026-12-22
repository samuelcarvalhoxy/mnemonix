import {test} from 'node:test';
import assert from 'node:assert/strict';
import {
  ManualTestError,
  manualTestGrant,
  manualTestGrantStatement,
  manualTestRevokeStatement,
  runManualTestGrant,
  runManualTestRevoke
} from '../api/_manual-test.js';

const now = 1_800_000_000_000;
const day = 86400000;
const userId = '123e4567-e89b-12d3-a456-426614174000';
const qaEnv = {VERCEL_ENV: 'preview', MNEMOLUME_MANUAL_TEST: '1'};
const base = {env: qaEnv, userId, now, confirm: 'manual_test'};

test('manual_test: producao e recusada mesmo com opt-in', () => {
  for (const env of [
    {VERCEL_ENV: 'production', MNEMOLUME_MANUAL_TEST: '1'},
    {NODE_ENV: 'production', MNEMOLUME_MANUAL_TEST: '1'},
    undefined
  ]) {
    assert.throws(
      () => manualTestGrant({...base, env}),
      error => error instanceof ManualTestError && error.code === 'manual_test_production_forbidden'
    );
  }
});

test('manual_test: sem opt-in explicito nao concede', () => {
  for (const env of [{VERCEL_ENV: 'preview'}, {VERCEL_ENV: 'preview', MNEMOLUME_MANUAL_TEST: 'true'}]) {
    assert.throws(
      () => manualTestGrant({...base, env}),
      error => error.code === 'manual_test_not_enabled'
    );
  }
});

test('manual_test: confirmacao, usuario e dias sao validados', () => {
  assert.throws(() => manualTestGrant({...base, confirm: 'sim'}), error => error.code === 'manual_test_confirm_required');
  assert.throws(() => manualTestGrant({...base, userId: 'sam'}), error => error.code === 'manual_test_invalid_user');
  for (const days of [0, 31, 1.5, '30']) {
    assert.throws(() => manualTestGrant({...base, days}), error => error.code === 'manual_test_invalid_days');
  }
});

test('manual_test: concessao premium por periodo, padrao 30 dias', () => {
  const grant = manualTestGrant(base);
  assert.equal(grant.plan, 'premium');
  assert.equal(grant.source, 'manual_test');
  assert.equal(grant.periodEnd, new Date(now + 30 * day).toISOString());
  assert.equal(manualTestGrant({...base, days: 7}).periodEnd, new Date(now + 7 * day).toISOString());
});

test('manual_test: upsert nao sobrescreve periodo pago ativo', () => {
  const statement = manualTestGrantStatement(manualTestGrant(base));
  assert.match(statement.text, /source = 'manual_test'/);
  assert.match(statement.text, /WHERE mnemonix_entitlements\.source = 'manual_test'/);
  assert.match(statement.text, /period_end <= now\(\)/);
  assert.deepEqual(statement.params, [userId, new Date(now + 30 * day).toISOString(), 30]);
  assert.match(statement.text, /GREATEST\(now\(\), COALESCE\(mnemonix_entitlements\.period_end, now\(\)\)\)/);
  assert.match(statement.text, /\$3::int \* interval '1 day'/, 'renovar empilha dias, nao so estende ate now+days');
  assert.match(statement.text, /auth_version = mnemonix_entitlements\.auth_version \+ 1/);
});

test('manual_test: run devolve granted conforme a trava do banco', async () => {
  const calls = [];
  const granted = await runManualTestGrant(async (text, params) => {
    calls.push([text, params]);
    return [{user_id: userId, plan: 'premium', source: 'manual_test'}];
  }, base);
  assert.equal(granted.granted, true);
  assert.equal(calls.length, 1);

  const blocked = await runManualTestGrant(async () => [], base);
  assert.equal(blocked.granted, false, 'periodo pago ativo: nada concedido, sem erro');
  assert.equal(blocked.row, null);
});

test('manual_test: revogacao so toca concessao manual_test', async () => {
  const statement = manualTestRevokeStatement({env: qaEnv, userId});
  assert.match(statement.text, /WHERE user_id = \$1 AND source = 'manual_test'/);
  assert.match(statement.text, /auth_version = auth_version \+ 1/, 'revogar incrementa auth_version (B12/B13)');
  assert.deepEqual(statement.params, [userId]);
  assert.throws(
    () => manualTestRevokeStatement({env: {VERCEL_ENV: 'production', MNEMOLUME_MANUAL_TEST: '1'}, userId}),
    error => error.code === 'manual_test_production_forbidden'
  );
  const revoked = await runManualTestRevoke(async () => [{user_id: userId, plan: 'free'}], {env: qaEnv, userId});
  assert.equal(revoked.revoked, true);
});
