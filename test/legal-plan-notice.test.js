import {test} from 'node:test';
import assert from 'node:assert/strict';
import {LEGAL, PLAN_NOTICE, TERMS_VERSION} from '../public/assets/legal.js';

test('Termos 2026-12-22.1 cobrem cotas Grátis e preservação', () => {
  assert.equal(TERMS_VERSION, '2026-12-22.1');
  const access = LEGAL.terms.sections.find(([title]) => title === 'Acesso e preços')?.[1] || '';
  assert.match(access, /2 textos, 200 palavras por texto e 400 palavras no total/);
  assert.match(access, /preservados/);
  assert.match(access, /leitura, treino, redução, exclusão e exportação/);
  assert.match(access, /bloqueia apenas criar um novo texto ou aumentar/);
  assert.match(access, /Nenhum plano pago está ativo ou à venda/);
  assert.match(access, /não há checkout disponível/);
});

test('aviso no app comunica limite sem prometer venda do Premium', () => {
  assert.match(PLAN_NOTICE, /2 textos/);
  assert.match(PLAN_NOTICE, /200 palavras por texto e 400 palavras no total/);
  assert.match(PLAN_NOTICE, /nada é apagado/);
  assert.match(PLAN_NOTICE, /Premium ainda não está à venda/);
  assert.doesNotMatch(PLAN_NOTICE, /assine|compre|R\$/i);
});
