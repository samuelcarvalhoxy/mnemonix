import {test} from 'node:test';
import assert from 'node:assert/strict';
import {PLANS, checkQuota, countWords, effectivePlan, planLimits, quotaDecision, stackPeriodEnd, usageOf} from '../public/assets/limits.js';

const now = 1_800_000_000_000;
const day = 86400000;
const text = (id, words) => [id, {updated: now, doc: {source: Array(words).fill('palavra').join(' ')}}];
const library = (...entries) => Object.fromEntries(entries);
const change = (id, words) => ({id, doc: {source: Array(words).fill('palavra').join(' ')}});

test('limites aprovados M048/M072: Gratis 2/200/400 e Premium 12/1500/18000', () => {
  assert.deepEqual({...PLANS.free}, {id: 'free', maxTexts: 2, maxWordsPerText: 200, maxTotalWords: 400});
  assert.deepEqual({...PLANS.premium}, {id: 'premium', maxTexts: 12, maxWordsPerText: 1500, maxTotalWords: 18000});
  assert.equal(planLimits('plus'), PLANS.free, 'plano desconhecido cai para Gratis');
  assert.equal(planLimits(undefined), PLANS.free);
});

test('plano efetivo: premium so com periodo vigente no servidor', () => {
  assert.equal(effectivePlan(null, now), 'free');
  assert.equal(effectivePlan({plan: 'premium', periodEnd: now + day}, now), 'premium');
  assert.equal(effectivePlan({plan: 'premium', period_end: new Date(now + day).toISOString()}, now), 'premium');
  assert.equal(effectivePlan({plan: 'premium', periodEnd: now}, now), 'free', 'vencido volta a Gratis');
  assert.equal(effectivePlan({plan: 'premium'}, now), 'free');
  assert.equal(effectivePlan({plan: 'free', periodEnd: now + day}, now), 'free');
});

test('Pix avulso empilha 30 dias sem perder dias ja pagos', () => {
  assert.equal(stackPeriodEnd(null, now), now + 30 * day);
  assert.equal(stackPeriodEnd(now - day, now), now + 30 * day, 'vencido recomeca de agora');
  assert.equal(stackPeriodEnd(now + 10 * day, now), now + 40 * day, 'renovar antes empilha');
});

test('contagem de palavras segue place-engine (hifen, acento, numero)', () => {
  assert.equal(countWords('Boa noite a todos.'), 4);
  assert.equal(countWords('guarda-chuva bem-vindo'), 2);
  assert.equal(countWords('ação 2026 coração'), 3);
  assert.equal(countWords(''), 0);
  assert.equal(countWords(null), 0);
});

test('usageOf ignora textos excluidos e soma o total', () => {
  const usage = usageOf(library(text('a', 150), text('b', 200), ['c', {updated: now, doc: null}]));
  assert.equal(usage.textCount, 2);
  assert.equal(usage.totalWords, 350);
  assert.deepEqual(usage.wordsById, {a: 150, b: 200});
});

test('Gratis: fronteiras exatas passam e +1 falha com quota_exceeded', () => {
  const empty = library();
  assert.equal(checkQuota({plan: 'free', texts: empty, change: change('a', 200)}).ok, true);
  const overWords = checkQuota({plan: 'free', texts: empty, change: change('a', 201)});
  assert.equal(overWords.ok, false);
  assert.equal(overWords.code, 'quota_exceeded');
  assert.equal(overWords.reason, 'words_per_text');

  const full = library(text('a', 200), text('b', 200));
  const third = checkQuota({plan: 'free', texts: full, change: change('c', 1)});
  assert.equal(third.ok, false);
  assert.equal(third.reason, 'text_count');
  assert.equal(third.usage.totalWords, 400);
});

test('Premium: 12 textos de 1500 cabem; o 13o e 1501 palavras falham', () => {
  const entries = Array.from({length: 11}, (_, i) => text('t' + i, 1500));
  const eleven = library(...entries);
  assert.equal(checkQuota({plan: 'premium', texts: eleven, change: change('t11', 1500)}).ok, true);
  const twelve = library(...entries, text('t11', 1500));
  assert.equal(usageOf(twelve).totalWords, 18000);
  assert.equal(checkQuota({plan: 'premium', texts: twelve, change: change('t12', 1)}).reason, 'text_count');
  assert.equal(checkQuota({plan: 'premium', texts: library(), change: change('x', 1501)}).reason, 'words_per_text');
});

test('downgrade sem perda: ler/reduzir/excluir sempre; criar/aumentar bloqueia', () => {
  const legacy = library(text('a', 1500), text('b', 1500), text('c', 1500));
  assert.equal(checkQuota({plan: 'free', texts: legacy, change: change('a', 1400)}).ok, true, 'reduzir acima da cota');
  assert.equal(checkQuota({plan: 'free', texts: legacy, change: change('a', 1500)}).ok, true, 'manter tamanho');
  assert.equal(checkQuota({plan: 'free', texts: legacy, change: {id: 'a', doc: null}}).ok, true, 'excluir');
  assert.equal(checkQuota({plan: 'free', texts: legacy, change: change('a', 1501)}).ok, false, 'aumentar fonte');
  assert.equal(checkQuota({plan: 'free', texts: legacy, change: change('d', 1)}).ok, false, 'criar novo');
});

test('editar dentro da cota usa o total resultante, nao soma duplicada', () => {
  const texts = library(text('a', 200), text('b', 100));
  assert.equal(checkQuota({plan: 'free', texts, change: change('b', 200)}).ok, true, 'total resultante 400');
  const over = checkQuota({plan: 'free', texts: library(text('a', 200), text('b', 199)), change: change('b', 201)});
  assert.equal(over.ok, false);
});

// PV-12 passo (b): decisao do servidor, regressoes C03/C04 de M070.
const premium = {plan: 'premium', period_end: new Date(now + day).toISOString()};
const dated = (id, words, updated = now) => ({id, updated, doc: {source: Array(words).fill('palavra').join(' ')}});

test('C03: 13o texto Premium e rejeitado, nao descartado em silencio', () => {
  const texts = library(...Array.from({length: 12}, (_, i) => text('t' + i, 10)));
  const decision = quotaDecision({entitlement: premium, texts, change: dated('novo', 10), now});
  assert.equal(decision.ok, false);
  assert.equal(decision.code, 'quota_exceeded');
  assert.equal(decision.reason, 'text_count');
});

test('C04: ultima vaga do Gratis aceita um e rejeita o seguinte', () => {
  const texts = library(text('a', 100));
  assert.equal(quotaDecision({entitlement: null, texts, change: dated('b', 100), now}).ok, true);
  const full = library(text('a', 100), text('b', 100));
  const decision = quotaDecision({entitlement: null, texts: full, change: dated('c', 1), now});
  assert.equal(decision.ok, false);
  assert.equal(decision.reason, 'text_count');
});

test('servidor: sem entitlement e Gratis; vencido volta a Gratis sem apagar', () => {
  const texts = library(text('a', 150), text('b', 150), text('c', 150));
  const expired = {plan: 'premium', period_end: new Date(now - day).toISOString()};
  // reduzir texto existente acima da cota continua permitido (downgrade sem perda)
  assert.equal(quotaDecision({entitlement: expired, texts, change: dated('a', 100), now}).ok, true);
  // aumentar alem da cota gratuita e rejeitado com motivo explicito
  const decision = quotaDecision({entitlement: expired, texts, change: dated('a', 201), now});
  assert.equal(decision.ok, false);
  assert.equal(decision.plan, 'free');
});

test('servidor: mudanca antiga de outro dispositivo nao vira 409', () => {
  const texts = library(text('a', 100), text('b', 100));
  const stale = dated('a', 500, now - 1000);
  assert.deepEqual(quotaDecision({entitlement: null, texts, change: stale, now}), {ok: true, stale: true});
  assert.equal(quotaDecision({entitlement: null, texts, change: {id: 'a', updated: now, doc: null}, now}).ok, true);
  assert.equal(quotaDecision({entitlement: null, texts, change: undefined, now}).ok, true);
});

test('QA M074: fallback estrito, datas normalizadas e fontes em lista', () => {
  assert.equal(planLimits('constructor'), PLANS.free);
  assert.equal(checkQuota({plan: 'constructor', texts: library(), change: change('a', 201)}).ok, false);
  assert.equal(stackPeriodEnd(new Date(now + 10 * day), now), now + 40 * day);
  assert.equal(stackPeriodEnd(new Date(now + 10 * day).toISOString(), now), now + 40 * day);
  assert.equal(usageOf(['uma duas três', 'quatro cinco']).totalWords, 5);
});
