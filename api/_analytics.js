import {createHmac} from 'node:crypto';

export const ANALYTICS_CONSENT_VERSION = '2026-12-21.1';
export const SERVER_EVENTS = new Set([
  'signup_mail_accepted', 'email_verified', 'login_success',
  'password_reset_completed', 'first_sync', 'training_activity_day'
]);
export const CLIENT_EVENTS = new Set(['page_view', 'johnplace_started', 'johnplace_completed', 'training_completed']);
export const ANALYTICS_MODULES = new Set(['major', 'dominic', 'loci', 'cards', 'numbers', 'study', 'john-place']);
export const ANALYTICS_ROUTES = new Set(['inicio', 'treinos', 'treino', 'progresso', 'biblioteca', 'conta', 'auth', 'legal', 'suporte']);
const UUID = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const SCOPE = /^[a-z0-9][a-z0-9-]{2,63}$/;

export function analyticsConfig(env = process.env) {
  const key = typeof env.MNEMOLUME_ANALYTICS_HMAC_KEY === 'string' ? env.MNEMOLUME_ANALYTICS_HMAC_KEY : '';
  const scope = typeof env.MNEMOLUME_ANALYTICS_SCOPE === 'string' ? env.MNEMOLUME_ANALYTICS_SCOPE.trim() : '';
  return {
    enabled: env.MNEMOLUME_ANALYTICS_ENABLED === 'true' && key.length >= 32 && SCOPE.test(scope),
    key,
    scope
  };
}

export const analyticsEnabled = (env = process.env) => analyticsConfig(env).enabled;

export function subjectHash(userId, config = analyticsConfig()) {
  if (!config.enabled || !UUID.test(String(userId || ''))) return null;
  return createHmac('sha256', config.key).update(`${config.scope}:account:${userId}`).digest('hex');
}

function dedupeHash(value, config) {
  return createHmac('sha256', config.key).update(`${config.scope}:dedupe:${value}`).digest('hex');
}

export function analyticsDay(date = new Date()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Bahia', year: 'numeric', month: '2-digit', day: '2-digit'
  }).format(date);
}

export function cleanClientEvents(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  if (Object.keys(body).some(key => key !== 'events') || !Array.isArray(body.events) || body.events.length > 20) return null;
  const events = [];
  for (const event of body.events) {
    if (!event || typeof event !== 'object' || Array.isArray(event)) return null;
    if (Object.keys(event).some(key => !['name', 'module', 'route', 'eventId'].includes(key))) return null;
    if (!CLIENT_EVENTS.has(event.name)) return null;
    if (event.module !== undefined && !ANALYTICS_MODULES.has(event.module)) return null;
    if (event.route !== undefined && !ANALYTICS_ROUTES.has(event.route)) return null;
    if (event.eventId !== undefined && !UUID.test(event.eventId)) return null;
    if (event.name === 'page_view' && (!event.route || event.module)) return null;
    if (event.name !== 'page_view' && (!event.module || event.route)) return null;
    events.push({name: event.name, module: event.module || null, route: event.route || null, eventId: event.eventId || null});
  }
  return events;
}

export const analyticsSchema = [
  `CREATE TABLE IF NOT EXISTS mnemonix_analytics_consents (
    user_id uuid PRIMARY KEY REFERENCES mnemonix_users(id) ON DELETE CASCADE,
    version text NOT NULL, enabled boolean NOT NULL DEFAULT false,
    updated_at timestamptz NOT NULL DEFAULT now()
  )`,
  `CREATE TABLE IF NOT EXISTS mnemonix_analytics_events (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    event_name text NOT NULL, subject_hash text, event_day date NOT NULL,
    module text, route text, source text NOT NULL CHECK(source IN ('server','client')),
    dedupe_key text UNIQUE, created_at timestamptz NOT NULL DEFAULT now()
  )`,
  'CREATE INDEX IF NOT EXISTS mnemonix_analytics_events_day_idx ON mnemonix_analytics_events(event_day,event_name)',
  'CREATE INDEX IF NOT EXISTS mnemonix_analytics_events_subject_idx ON mnemonix_analytics_events(subject_hash,event_day) WHERE subject_hash IS NOT NULL',
  'CREATE INDEX IF NOT EXISTS mnemonix_analytics_events_created_idx ON mnemonix_analytics_events(created_at)',
  `CREATE TABLE IF NOT EXISTS mnemonix_analytics_daily (
    event_day date NOT NULL, event_name text NOT NULL, module text NOT NULL DEFAULT '',
    route text NOT NULL DEFAULT '', total bigint NOT NULL DEFAULT 0,
    PRIMARY KEY(event_day,event_name,module,route)
  )`
];

let schemaReady;
export async function ensureAnalyticsSchema(sql) {
  if (!schemaReady) {
    schemaReady = sql.transaction([
      sql`SELECT pg_advisory_xact_lock(137092173)`,
      ...analyticsSchema.map(statement => sql.query(statement))
    ]).catch(error => { schemaReady = undefined; throw error; });
  }
  return schemaReady;
}

async function hasConsent(sql, userId) {
  const [row] = await sql`SELECT enabled FROM mnemonix_analytics_consents
    WHERE user_id=${userId} AND version=${ANALYTICS_CONSENT_VERSION}`;
  return row?.enabled === true;
}

async function bounded(work, timeoutMs = 750) {
  let timer;
  try {
    return await Promise.race([
      work,
      new Promise(resolve => { timer = setTimeout(() => resolve(false), timeoutMs); })
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function insertEvents(sql, rows) {
  if (!rows.length) return true;
  const statements = rows.map(row => sql`INSERT INTO mnemonix_analytics_events
    (event_name,subject_hash,event_day,module,route,source,dedupe_key)
    VALUES (${row.name},${row.subject},${row.day},${row.module},${row.route},${row.source},${row.dedupe})
    ON CONFLICT (dedupe_key) DO NOTHING`);
  const aggregates = new Map();
  for (const row of rows) {
    if (row.subject && !row.aggregate) continue;
    const key = [row.day, row.name, row.module || '', row.route || ''].join('|');
    aggregates.set(key, {...row, total: (aggregates.get(key)?.total || 0) + 1});
  }
  for (const row of aggregates.values()) {
    statements.push(sql`INSERT INTO mnemonix_analytics_daily(event_day,event_name,module,route,total)
      VALUES (${row.day},${row.name},${row.module || ''},${row.route || ''},${row.total})
      ON CONFLICT (event_day,event_name,module,route) DO UPDATE SET total=mnemonix_analytics_daily.total+excluded.total`);
  }
  statements.push(sql`DELETE FROM mnemonix_analytics_events WHERE created_at < now() - interval '14 days'`);
  statements.push(sql`DELETE FROM mnemonix_analytics_daily WHERE event_day < CURRENT_DATE - interval '90 days'`);
  await sql.transaction(statements);
  return true;
}

export async function recordServerEvent(sql, {name, userId = null, module = null, aggregate = false, consentAlreadyGranted = false} = {}, env = process.env) {
  const config = analyticsConfig(env);
  if (!config.enabled || !SERVER_EVENTS.has(name)) return false;
  if (module !== null && !ANALYTICS_MODULES.has(module)) return false;
  try {
    return await bounded((async () => {
      await ensureAnalyticsSchema(sql);
      if (userId && !consentAlreadyGranted && !await hasConsent(sql, userId)) return false;
      const subject = userId ? subjectHash(userId, config) : null;
      if (userId && !subject) return false;
      const day = analyticsDay();
      let dedupe = null;
      if (subject && ['email_verified', 'first_sync'].includes(name)) dedupe = dedupeHash(`${subject}:${name}`, config);
      if (subject && name === 'training_activity_day') dedupe = dedupeHash(`${subject}:${name}:${day}`, config);
      return insertEvents(sql, [{name, subject, day, module, route: null, source: 'server', dedupe, aggregate}]);
    })());
  } catch {
    return false;
  }
}

export async function recordClientEvents(sql, events, userId = null, env = process.env) {
  const config = analyticsConfig(env);
  if (!config.enabled || !Array.isArray(events) || !events.length) return false;
  try {
    return await bounded((async () => {
      await ensureAnalyticsSchema(sql);
      const consented = userId ? await hasConsent(sql, userId) : false;
      const subject = consented ? subjectHash(userId, config) : null;
      const day = analyticsDay();
      const rows = [];
      for (const event of events) {
        // Visitor page views are aggregate-only. Account-linked client events
        // require the specific analytics consent; no heuristic identity link.
        if (event.name !== 'page_view' && !subject) continue;
        rows.push({
          name: event.name,
          subject: event.name === 'page_view' ? null : subject,
          day,
          module: event.module,
          route: event.route,
          source: 'client',
          dedupe: event.eventId ? dedupeHash(`client:${event.eventId}`, config) : null,
          aggregate: event.name === 'page_view'
        });
        if (subject && ['training_completed', 'johnplace_completed'].includes(event.name)) {
          rows.push({
            name: 'training_activity_day', subject, day, module: event.module, route: null,
            source: 'client', dedupe: dedupeHash(`${subject}:training_activity_day:${day}`, config), aggregate: false
          });
        }
      }
      return insertEvents(sql, rows);
    })());
  } catch {
    return false;
  }
}

export async function setAnalyticsConsent(sql, userId, enabled, env = process.env) {
  const config = analyticsConfig(env);
  if (!config.enabled || !UUID.test(String(userId || ''))) return false;
  try {
    await ensureAnalyticsSchema(sql);
    const subject = subjectHash(userId, config);
    if (enabled) {
      await sql`INSERT INTO mnemonix_analytics_consents(user_id,version,enabled,updated_at)
        VALUES (${userId},${ANALYTICS_CONSENT_VERSION},true,now())
        ON CONFLICT (user_id) DO UPDATE SET version=excluded.version,enabled=true,updated_at=now()`;
    } else {
      await sql.transaction([
        sql`DELETE FROM mnemonix_analytics_events WHERE subject_hash=${subject}`,
        sql`INSERT INTO mnemonix_analytics_consents(user_id,version,enabled,updated_at)
          VALUES (${userId},${ANALYTICS_CONSENT_VERSION},false,now())
          ON CONFLICT (user_id) DO UPDATE SET version=excluded.version,enabled=false,updated_at=now()`
      ]);
    }
    return true;
  } catch {
    return false;
  }
}

export async function analyticsConsent(sql, userId, env = process.env) {
  if (!analyticsEnabled(env) || !UUID.test(String(userId || ''))) return false;
  try {
    await ensureAnalyticsSchema(sql);
    return await hasConsent(sql, userId);
  } catch {
    return false;
  }
}
