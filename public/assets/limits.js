// PV-12: modulo unico de limites por plano (cliente e servidor).
// Numeros aprovados por Sam em M048 e ratificados no PV-08 (M072):
// estreia Gratis + Premium; Plus so apos testes de desempenho (fora daqui).
// Este modulo e puro: nao le banco, sessao nem relogio alem do `now` recebido.
// Quem decide o plano vigente e o servidor (entitlement), nunca o cliente.

export const PLANS = Object.freeze({
  free: Object.freeze({id: 'free', maxTexts: 2, maxWordsPerText: 200, maxTotalWords: 400}),
  premium: Object.freeze({id: 'premium', maxTexts: 12, maxWordsPerText: 1500, maxTotalWords: 18000})
});

export const PREMIUM_PERIOD_DAYS = 30;
const DAY_MS = 86400000;

export function planLimits(plan) {
  return plan === 'premium' ? PLANS.premium : PLANS.free;
}

// Plano efetivo a partir do entitlement gravado no servidor.
// Sem linha, plano desconhecido ou periodo vencido = Grátis (sem apagar nada).
export function effectivePlan(entitlement, now = Date.now()) {
  if (!entitlement || entitlement.plan !== 'premium') return 'free';
  const end = entitlement.periodEnd ?? entitlement.period_end;
  const endMs = end instanceof Date ? end.getTime()
    : typeof end === 'number' ? end
    : typeof end === 'string' ? Date.parse(end)
    : NaN;
  return Number.isFinite(endMs) && endMs > now ? 'premium' : 'free';
}

// Pix avulso (M068): cada compra confirmada empilha 30 dias a partir de
// max(agora, fim do periodo atual); renovar antes de vencer nao perde dias.
// So deve ser chamado apos confirmacao validada (webhook/reconciliacao).
export function stackPeriodEnd(currentEnd, now = Date.now(), days = PREMIUM_PERIOD_DAYS) {
  const parsed = currentEnd instanceof Date ? currentEnd.getTime()
    : typeof currentEnd === 'string' ? Date.parse(currentEnd)
    : currentEnd;
  const current = typeof parsed === 'number' && Number.isFinite(parsed) ? parsed : 0;
  return Math.max(now, current) + days * DAY_MS;
}

// Mesma contagem de place-engine.js words(): letras/numeros Unicode,
// com hifen/apostrofo internos. Manter as duas em sincronia.
export function countWords(source) {
  const found = String(source ?? '').normalize('NFC').toLocaleLowerCase('pt-BR')
    .match(/[\p{L}\p{N}]+(?:[-’'][\p{L}\p{N}]+)*/gu);
  return found ? found.length : 0;
}

const sourceOf = entry => typeof entry === 'string' ? entry : entry?.doc?.source ?? entry?.source ?? '';

// Uso atual da biblioteca: textos ativos (doc presente) e palavras.
// Aceita o mapa library.texts ({id: {updated, doc}}) ou lista de docs/fontes.
export function usageOf(texts) {
  const entries = Array.isArray(texts)
    ? texts.map((entry, index) => [String(index), entry])
    : Object.entries(texts || {});
  const wordsById = {};
  let textCount = 0;
  let totalWords = 0;
  for (const [id, entry] of entries) {
    if (!entry || (entry.doc === null && 'doc' in entry)) continue;
    const words = countWords(sourceOf(entry));
    wordsById[id] = words;
    textCount += 1;
    totalWords += words;
  }
  return {textCount, totalWords, wordsById};
}

// Decide se uma mudanca de texto cabe na cota do plano vigente.
// change: {id, doc} com doc null = exclusao (sempre permitida).
// Downgrade sem perda (M069): reduzir ou manter o tamanho de um texto
// existente e sempre permitido, mesmo acima da cota; criar texto novo ou
// aumentar fonte so dentro da cota. Nada e apagado nem descartado aqui:
// quem chama devolve erro explicito 409 quota_exceeded quando ok=false.
export function checkQuota({plan, texts, change}) {
  const limits = planLimits(plan);
  const usage = usageOf(texts);
  const base = {plan: limits.id, limits, usage};
  if (!change || !change.doc) return {ok: true, ...base};

  const newWords = countWords(sourceOf(change));
  const previousWords = usage.wordsById[change.id];
  const isNew = previousWords === undefined;
  if (!isNew && newWords <= previousWords) return {ok: true, ...base};

  const next = {
    textCount: usage.textCount + (isNew ? 1 : 0),
    totalWords: usage.totalWords - (previousWords || 0) + newWords
  };
  const reason = next.textCount > limits.maxTexts ? 'text_count'
    : newWords > limits.maxWordsPerText ? 'words_per_text'
    : next.totalWords > limits.maxTotalWords ? 'total_words'
    : null;
  return reason
    ? {ok: false, code: 'quota_exceeded', reason, ...base, next}
    : {ok: true, ...base, next};
}

// Decisao de cota no servidor para um textChange (PV-12 passo b).
// Mudanca antiga (updated menor que o gravado) e ignorada pelo
// applyTextChange, entao nao pode virar 409: outro dispositivo ja venceu.
// A disputa pela ultima vaga (C04/M070) se resolve porque quem chama
// reavalia esta decisao a cada tentativa do CAS de versao.
export function quotaDecision({entitlement, texts, change, now = Date.now()}) {
  if (!change || !change.doc) return {ok: true};
  const previous = texts?.[change.id];
  if (previous && typeof change.updated === 'number' && previous.updated > change.updated) {
    return {ok: true, stale: true};
  }
  return checkQuota({plan: effectivePlan(entitlement, now), texts, change});
}
