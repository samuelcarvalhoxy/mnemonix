// PV-12 passo (d) — concessao manual_test para QA (PV-13), somente ambiente isolado.
// Nunca concede em producao: exige opt-in explicito MNEMOLUME_MANUAL_TEST=1
// (preview/local) e recusa VERCEL_ENV/NODE_ENV=production. Nao e rota HTTP;
// quem executa e o agente de QA no seu ambiente, com o banco isolado dele.
// Sem linha de entitlement a conta e Gratis; manual_test so eleva conta de
// teste e nunca sobrescreve periodo pago ativo (pix_prepaid/card_subscription).

const DAY = 86400000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class ManualTestError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

function assertIsolated(env) {
  if (!env || env.VERCEL_ENV === 'production' || env.NODE_ENV === 'production') {
    throw new ManualTestError('manual_test_production_forbidden', 'manual_test nunca roda em producao');
  }
  if (env.MNEMOLUME_MANUAL_TEST !== '1') {
    throw new ManualTestError('manual_test_not_enabled', 'defina MNEMOLUME_MANUAL_TEST=1 apenas em preview/local de QA');
  }
}

function assertUserId(userId) {
  if (typeof userId !== 'string' || !UUID.test(userId)) {
    throw new ManualTestError('manual_test_invalid_user', 'userId deve ser o uuid da conta de teste');
  }
}

// Validacao pura: devolve a concessao pronta para gravar, sem tocar o banco.
export function manualTestGrant({env, userId, days = 30, now = Date.now(), confirm} = {}) {
  assertIsolated(env);
  assertUserId(userId);
  if (confirm !== 'manual_test') {
    throw new ManualTestError('manual_test_confirm_required', "confirm deve ser exatamente 'manual_test'");
  }
  if (!Number.isInteger(days) || days < 1 || days > 30) {
    throw new ManualTestError('manual_test_invalid_days', 'days deve ser inteiro entre 1 e 30');
  }
  return Object.freeze({
    userId,
    plan: 'premium',
    source: 'manual_test',
    days,
    periodEnd: new Date(now + days * DAY).toISOString()
  });
}

// Upsert com trava: se ja existe periodo pago ativo de outra fonte, nada muda
// e nenhuma linha volta (granted=false). Renovar manual_test empilha os dias
// a partir de max(agora, fim vigente), como o Pix avulso (M068). Toda
// transicao incrementa auth_version (guarda B12/B13 em api/_entitlement.js).
export function manualTestGrantStatement(grant) {
  return {
    text: `INSERT INTO mnemonix_entitlements (user_id, plan, period_end, source, auth_version)
      VALUES ($1, 'premium', $2::timestamptz, 'manual_test', 1)
      ON CONFLICT (user_id) DO UPDATE
        SET plan = 'premium',
            period_end = GREATEST(now(), COALESCE(mnemonix_entitlements.period_end, now()))
              + ($3::int * interval '1 day'),
            source = 'manual_test',
            auth_version = mnemonix_entitlements.auth_version + 1,
            updated_at = now()
        WHERE mnemonix_entitlements.source = 'manual_test'
           OR mnemonix_entitlements.period_end IS NULL
           OR mnemonix_entitlements.period_end <= now()
      RETURNING user_id, plan, period_end, source`,
    params: [grant.userId, grant.periodEnd, grant.days]
  };
}

// Revoga so concessao manual_test (teste de downgrade sem perda do PV-13);
// periodo pago de outra fonte nunca e tocado.
export function manualTestRevokeStatement({env, userId} = {}) {
  assertIsolated(env);
  assertUserId(userId);
  return {
    text: `UPDATE mnemonix_entitlements
      SET plan = 'free', period_end = NULL,
          auth_version = auth_version + 1, updated_at = now()
      WHERE user_id = $1 AND source = 'manual_test'
      RETURNING user_id, plan, period_end, source`,
    params: [userId]
  };
}

// query(text, params) -> linhas (ex.: sql.query do Neon). Devolve granted
// false, sem erro, quando a trava anti-sobrescrita bloqueou a concessao.
export async function runManualTestGrant(query, options) {
  const grant = manualTestGrant(options);
  const statement = manualTestGrantStatement(grant);
  const rows = await query(statement.text, statement.params);
  return {granted: rows.length > 0, grant, row: rows[0] ?? null};
}

export async function runManualTestRevoke(query, options) {
  const statement = manualTestRevokeStatement(options);
  const rows = await query(statement.text, statement.params);
  return {revoked: rows.length > 0, row: rows[0] ?? null};
}
