import {test} from 'node:test';
import assert from 'node:assert/strict';
import {trainingWriteStatement} from '../api/_entitlement.js';

const base = {
  userId: '123e4567-e89b-12d3-a456-426614174000',
  operationId: '123e4567-e89b-12d3-a456-426614174001',
  version: 7,
  state: {library: {texts: {}}}
};

test('B12/B13: com entitlement, escrita exige auth_version relido e trava FOR SHARE', () => {
  const statement = trainingWriteStatement({
    ...base,
    entitlement: {plan: 'premium', period_end: '2027-01-01T00:00:00Z', auth_version: 3},
    reliedPremium: true
  });
  assert.match(statement.text, /EXISTS \(SELECT 1 FROM mnemonix_entitlements e/);
  assert.match(statement.text, /e\.auth_version=\$5/);
  assert.match(statement.text, /FOR SHARE/);
  assert.deepEqual(statement.params.slice(4), [3, true]);
});

test('B12/B13: cota que so cabe no Premium exige periodo vigente no instante da escrita', () => {
  const statement = trainingWriteStatement({
    ...base,
    entitlement: {plan: 'premium', period_end: '2027-01-01T00:00:00Z', auth_version: 0},
    reliedPremium: true
  });
  assert.match(statement.text, /e\.plan='premium' AND e\.period_end > now\(\)/);
});

test('B12/B13: sem linha de entitlement, concessao concorrente invalida o CAS', () => {
  const statement = trainingWriteStatement({...base, entitlement: null});
  assert.match(statement.text, /NOT EXISTS \(SELECT 1 FROM mnemonix_entitlements WHERE user_id=\$2\)/);
  assert.equal(statement.params.length, 4);
});

test('B12/B13: mudanca sem crescimento de texto nao carrega guarda', () => {
  const statement = trainingWriteStatement({...base, entitlement: undefined});
  assert.doesNotMatch(statement.text, /mnemonix_entitlements/);
  assert.equal(statement.params.length, 4);
});

test('B12/B13: CAS de versao e idempotencia por operation_id preservados', () => {
  const statement = trainingWriteStatement({...base, entitlement: null});
  assert.match(statement.text, /version=\$3/);
  assert.match(statement.text, /operation_id=\$4/);
  assert.deepEqual(statement.params.slice(1), [base.userId, 7, base.operationId]);
});
