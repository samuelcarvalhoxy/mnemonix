import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';

const auth = readFileSync(new URL('../api/auth.js', import.meta.url), 'utf8');
const views = readFileSync(new URL('../public/assets/views.js', import.meta.url), 'utf8');

test('account mail outcomes are observable without logging addresses or tokens', () => {
  for (const event of [
    'accepted_by_provider',
    'send_failed',
    'no_send_existing_pending',
    'no_send_existing_account_or_cooldown',
    'no_send_unknown_account_or_cooldown'
  ]) assert.match(auth, new RegExp(event));
  assert.doesNotMatch(auth, /console\.info\([^\n]*(?<![\w.])(email|code|token)\b/i);
});

test('confirmation screen offers a resend path using the same signup data', () => {
  assert.match(views, /Não chegou\? Reenviar confirmação/);
  assert.match(views, /mesmo e-mail e a mesma senha do cadastro/);
});
