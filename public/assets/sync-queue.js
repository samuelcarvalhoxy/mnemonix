// PV-13: fila de sincronizacao diante de 409 quota_exceeded.
//
// O servidor recusa com 409 + code 'quota_exceeded' um textChange que nao
// cabe na cota do plano (api/data.js). Isso e uma rejeicao conhecida daquele
// item, nao uma falha generica: reenviar o mesmo item sempre devolvera 409 e
// travaria tudo que esta atras dele na fila (repro PV-13/M127: apagar o
// rascunho recusado enfileirava a exclusao atras da criacao recusada).
//
// Regras (M128):
// - So 409 quota_exceeded marca o item como bloqueado. 401/503/CAS (409 sem
//   code) e qualquer outro erro nao descartam nem substituem nada.
// - O rascunho bloqueado e o estado do conflito ficam persistidos no proprio
//   item pendente (campo `quotaBlocked`), guardado via putPending.
// - Se o usuario excluir ou editar/reduzir explicitamente esse mesmo texto,
//   o novo textChange substitui a operacao rejeitada na mesma posicao, com
//   novo operation_id. Operacoes posteriores do mesmo texto sao substituidas
//   pelo estado explicito mais recente (sem isso uma edicao antiga atras do
//   bloqueio recriaria um texto que o usuario acabou de excluir); os demais
//   campos dessas operacoes e todas as operacoes nao relacionadas
//   (event/events/reviews/library/preferences/legacy, outros textos) sao
//   preservados na ordem original.
// - Se o usuario excluir explicitamente OUTRO texto para liberar espaco,
//   so essa exclusao e marcada (`quotaRelease`) para ser aplicada antes do
//   item bloqueado; ao concluir, o bloqueio e reavaliado (limpo) e a fila
//   continua na ordem original, sem promover nenhuma outra alteracao.
// - Sem resolucao do usuario nao ha retry: o flush para no item bloqueado e
//   chamadas seguintes nao o reenviam, salvo retry explicito
//   ({retryBlocked:true}: botao de tentar de novo, evento online, login).
// - A operacao em voo e imutavel: uma acao nova sobre o mesmo texto entra
//   atras dela (nunca substitui o item ja enviado) e a conclusao remove o
//   item exato respondido, nao uma posicao que pode ter mudado (M134).

export const isQuotaError = error => error?.status === 409 && error?.code === 'quota_exceeded';

const textIdOf = item => item?.textChange?.id;
const isDeletion = item => Boolean(item?.textChange) && !item.textChange.doc;

// Remove o textChange de um item preservando os outros campos; devolve null
// se nao sobrar nada alem do operation_id e das marcas internas.
function withoutTextChange(item) {
  const {textChange, quotaBlocked, quotaRelease, ...rest} = item;
  return Object.keys(rest).some(key => key !== 'id') ? rest : null;
}

// Enfileira `change` em `pending` (mutando a lista) e devolve o item criado.
// `makeId` gera o operation_id (crypto.randomUUID no app).
export function enqueueChange(pending, change, makeId, {inFlightId = null} = {}) {
  let item = {...change, id: makeId()};
  const blockedIndex = pending.findIndex(entry => entry.quotaBlocked);
  if (blockedIndex >= 0 && change.textChange) {
    const blocked = pending[blockedIndex];
    if (textIdOf(blocked) === change.textChange.id && blocked.id !== inFlightId) {
      // Excluir/reduzir o proprio texto recusado substitui a operacao
      // rejeitada na mesma posicao, com novo operation_id, preservando
      // event/reviews/library que porventura dividiam a operacao rejeitada.
      const kept = withoutTextChange(blocked);
      const replacement = {...(kept || {}), ...change, id: item.id};
      pending[blockedIndex] = replacement;
      item = replacement;
      for (let i = pending.length - 1; i > blockedIndex; i--) {
        if (textIdOf(pending[i]) === change.textChange.id) {
          const kept = withoutTextChange(pending[i]);
          if (kept) pending[i] = kept;
          else pending.splice(i, 1);
        }
      }
      return item;
    }
    if (isDeletion(item)) {
      // Excluir outro texto para liberar espaco: so esta operacao,
      // explicitamente ordenada pelo usuario, fura a fila.
      item.quotaRelease = true;
    }
  }
  pending.push(item);
  return item;
}

// Indice do proximo item a enviar, ou -1 se a fila deve parar (item
// bloqueado sem resolucao). Nunca promove operacoes nao relacionadas.
export function nextFlushIndex(pending, {retryBlocked = false} = {}) {
  if (!pending.length) return -1;
  if (!pending[0].quotaBlocked || retryBlocked) return 0;
  return pending.findIndex(entry => entry.quotaRelease && !entry.quotaBlocked);
}

// Marca o item como rejeitado por cota (persistido junto do rascunho).
export function markQuotaBlocked(item) {
  item.quotaBlocked = true;
  return item;
}

// Remove o item exato enviado com sucesso (identidade, nunca posicao: a
// fila pode ter mudado com a requisicao em voo). Aceita indice por
// compatibilidade. Se ele era a exclusao que liberava espaco, limpa o
// bloqueio para reavaliacao na sequencia.
export function completeFlushItem(pending, itemOrIndex) {
  const index = typeof itemOrIndex === 'number' ? itemOrIndex : pending.indexOf(itemOrIndex);
  if (index < 0) return null;
  const [done] = pending.splice(index, 1);
  if (done?.quotaRelease) {
    const blocked = pending.find(entry => entry.quotaBlocked);
    if (blocked) delete blocked.quotaBlocked;
  }
  return done;
}

// Payload enviado ao servidor: sem as marcas internas da fila. O servidor
// (cleanChange) ja ignoraria campos extras, mas nao os enviamos.
export function flushPayload(item) {
  const {quotaBlocked, quotaRelease, ...payload} = item;
  return payload;
}

// Corrida: o usuario excluiu/editou o mesmo texto enquanto a operacao
// recusada ainda estava em voo, entao o novo textChange ja estava atras do
// bloqueio quando o 409 chegou. Nesse caso o estado explicito mais recente
// do mesmo texto substitui a operacao rejeitada (operation_id dele, nunca
// enviado, e diferente do rejeitado) e a fila continua. Devolve true se
// reconciliou.
export function reconcileBlocked(pending, makeId = () => crypto.randomUUID()) {
  const blockedIndex = pending.findIndex(entry => entry.quotaBlocked);
  if (blockedIndex < 0) return false;
  const blocked = pending[blockedIndex];
  let latest = null;
  for (let i = pending.length - 1; i > blockedIndex; i--) {
    if (textIdOf(pending[i]) === textIdOf(blocked)) {
      const isLatest = !latest;
      if (isLatest) latest = pending[i];
      const kept = withoutTextChange(pending[i]);
      if (kept) {
        // O residual do item mais recente nao pode repetir o operation_id
        // que a substituicao vai usar (handler idempotente ignoraria um
        // deles): ganha um id novo.
        if (isLatest) kept.id = makeId();
        pending[i] = kept;
      } else pending.splice(i, 1);
    }
  }
  if (!latest) {
    // Corrida M134-A: o usuario excluiu outro texto com a criacao ainda em
    // voo, antes de o 409 ser conhecido, entao a exclusao entrou sem marca.
    // Agora que o bloqueio e conhecido, a primeira exclusao explicita de
    // outro texto ja enfileirada vira a liberacao de espaco; nenhuma outra
    // operacao e promovida.
    const release = pending.slice(blockedIndex + 1)
      .find(entry => isDeletion(entry) && textIdOf(entry) !== textIdOf(blocked) && !entry.quotaBlocked);
    if (!release) return false;
    release.quotaRelease = true;
    return true;
  }
  const kept = withoutTextChange(blocked);
  pending[blockedIndex] = {...(kept || {}), textChange: latest.textChange, id: latest.id};
  return true;
}
