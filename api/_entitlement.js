// PV-13 B12/B13: serializa a escrita de treino com mudancas de entitlement.
//
// A decisao de cota e reavaliada a cada tentativa do CAS com o entitlement
// relido do banco (nunca o snapshot da sessao). A instrucao de escrita carrega
// a guarda de autorizacao na mesma instrucao atomica:
// - sem linha de entitlement: NOT EXISTS (se uma concessao inserir no meio,
//   o CAS falha e a proxima tentativa rele; escrever sob cota Gratis segue
//   valido porque concessao so amplia);
// - com linha: EXISTS com auth_version igual ao relido e FOR SHARE, que
//   bloqueia a transicao concorrente (revogacao/concessao) ate o fim da
//   instrucao; se a transicao venceu primeiro, o EXISTS reavalia com
//   auth_version novo e nada e gravado, forcando releitura e novo 409;
// - se a cota so coube no Premium, o predicado temporal exige
//   plan='premium' AND period_end > now() no instante da escrita
//   (expiracao sem transicao tambem bloqueia).
// Contrato: TODA transicao de entitlement (manual_test, Pix, cartao,
// revogacao, reembolso) incrementa auth_version na mesma instrucao que
// muda plan/period_end/source. Sem isso a guarda nao enxerga a mudanca.

export function trainingWriteStatement({userId, operationId, version, state, entitlement, reliedPremium = false}) {
  const params = [JSON.stringify(state), userId, version, operationId];
  let guard = '';
  if (entitlement !== undefined) {
    if (entitlement === null) {
      guard = ` AND NOT EXISTS (SELECT 1 FROM mnemonix_entitlements WHERE user_id=$2)`;
    } else {
      params.push(entitlement.auth_version, reliedPremium);
      guard = ` AND EXISTS (SELECT 1 FROM mnemonix_entitlements e
        WHERE e.user_id=$2 AND e.auth_version=$5
          AND ($6::boolean = false OR (e.plan='premium' AND e.period_end > now()))
        FOR SHARE)`;
    }
  }
  const text = `WITH updated AS (
      UPDATE mnemonix_training SET state=$1::jsonb,version=version+1
      WHERE user_id=$2 AND version=$3 AND NOT EXISTS
        (SELECT 1 FROM mnemonix_training_writes WHERE user_id=$2 AND operation_id=$4)${guard}
      RETURNING user_id,state
    ), operations AS (
      INSERT INTO mnemonix_training_writes(user_id,operation_id) SELECT user_id,$4 FROM updated
    ) SELECT state FROM updated`;
  return {text, params};
}
