import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mailConfigured} from '../api/_mail.js';
import {hasDatabase} from '../api/_db.js';

const keys = ['EMAIL_FROM','SMTP_HOST','SMTP_PORT','SMTP_USER','SMTP_PASSWORD','APP_URL','PREVIEW_DATABASE_URL'];
const all = [...keys.flatMap(key => ['MNEMOLUME_'+key,'MNEMONIX_'+key]),'RESEND_API_KEY','VERCEL_ENV'];
function isolated(fn) {
  const prev = Object.fromEntries(all.map(key => [key,process.env[key]]));
  try { for (const key of all) delete process.env[key]; fn(); }
  finally { for (const key of all) { if (prev[key] === undefined) delete process.env[key]; else process.env[key] = prev[key]; } }
}
const config = prefix => {
  for (const [key,value] of Object.entries({EMAIL_FROM:'Test <test@example.com>',SMTP_HOST:'smtp.example.com',SMTP_PORT:'465',SMTP_USER:'test@example.com',SMTP_PASSWORD:'fake-test-value',APP_URL:'https://example.com'})) process.env[prefix+key] = value;
};
test('new mail environment enables SMTP', () => isolated(() => { config('MNEMOLUME_'); assert.equal(mailConfigured(),true); }));
test('legacy mail environment remains supported', () => isolated(() => { config('MNEMONIX_'); assert.equal(mailConfigured(),true); }));
test('new environment takes precedence and incomplete config stays disabled', () => isolated(() => { assert.equal(mailConfigured(),false); config('MNEMONIX_'); process.env.MNEMOLUME_SMTP_PORT='123'; assert.equal(mailConfigured(),false); process.env.MNEMOLUME_SMTP_PORT='587'; assert.equal(mailConfigured(),true); }));
test('preview uses isolated database configuration with both prefixes', () => isolated(() => { process.env.VERCEL_ENV='preview'; assert.equal(hasDatabase(),false); process.env.MNEMONIX_PREVIEW_DATABASE_URL='test'; assert.equal(hasDatabase(),true); delete process.env.MNEMONIX_PREVIEW_DATABASE_URL; process.env.MNEMOLUME_PREVIEW_DATABASE_URL='test'; assert.equal(hasDatabase(),true); }));
