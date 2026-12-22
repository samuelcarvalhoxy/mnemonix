import {cleanDoc} from '../public/assets/place-engine.js';
import {database, ensureDatabase, hasDatabase} from './_db.js';
import {bodyOf, clean, json, sameOrigin} from './_http.js';
import {currentUser} from './_session.js';
import {applyChange, fromLegacy} from '../public/assets/progress.js';
import {emptyProgress, MODES, MAJOR} from '../public/assets/training.js';
import {recordServerEvent} from './_analytics.js';
import {checkQuota, quotaDecision} from '../public/assets/limits.js';
import {trainingWriteStatement} from './_entitlement.js';

const UUID = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const isMap = value => value && typeof value === 'object' && !Array.isArray(value);
const int = (value, low, high) => Number.isInteger(value) && value >= low && value <= high;

export function cleanChange(body) {
  const change = {};
  const now = Date.now();
  if (Object.hasOwn(body,'textChange')) {
    const t=body.textChange;
    if (!isMap(t) || !UUID.test(t.id) || !int(t.updated,1,now+300000)) return null;
    const doc=t.doc===null?null:cleanDoc(t.doc,now);
    if (t.doc!==null && (!doc || doc.updated!==t.updated)) return null;
    change.textChange={id:t.id,updated:t.updated,doc};
  }
  const cleanEvent = event => {
    if (!isMap(event)) return null;
    const {id, mode, correct, total, level, seconds, at} = event;
    if (!UUID.test(id) || !Object.hasOwn(MODES, mode) || !int(total, 1, 52)
      || !int(correct, 0, total) || !int(level, 1, 5) || !int(seconds, 0, 86400) || !int(at, 1, now + 300000)) return null;
    return {id, mode, correct, total, level, seconds, at};
  };
  if (Object.hasOwn(body,'event')) {
    const event = cleanEvent(body.event);
    if (!event) return null;
    change.event = event;
  }
  if (Object.hasOwn(body,'events')) {
    if (!Array.isArray(body.events) || body.events.length > 250) return null;
    const events = body.events.map(cleanEvent);
    if (events.some(event => !event)) return null;
    change.events = events;
  }
  if (isMap(body.library)) {
    const {major, dominic, places, study} = body.library;
    const out = {};
    if (isMap(major)) {
      out.major = Object.fromEntries(Object.entries(major).filter(([key, value]) => Object.hasOwn(MAJOR, key) && isMap(value))
        .map(([key, value]) => [key, {word: clean(value.word, 100), hint: clean(value.hint, 500)}]));
    }
    if (isMap(dominic)) {
      out.dominic = Object.fromEntries(Object.entries(dominic).filter(([key, pair]) => /^\d{2}$/.test(key) && Array.isArray(pair) && pair.length === 2)
        .map(([key, pair]) => [key, pair.map(value => clean(value, 80))]).filter(([, pair]) => pair.every(Boolean)));
    }
    if (Array.isArray(places)) out.places = places.slice(0, 15).map(value => clean(value, 75)).filter(Boolean);
    if (Array.isArray(study)) {
      out.study = study.slice(0, 200).filter(card => isMap(card) && UUID.test(card.id))
        .map(card => ({id: card.id, front: clean(card.front, 300), back: clean(card.back, 500)}))
        .filter(card => card.front && card.back);
    }
    change.library = out;
  }
  if (isMap(body.reviews)) {
    change.reviews = Object.fromEntries(Object.entries(body.reviews).slice(0, 900)
      .filter(([key, r]) => /^(major|dominic|study):[a-z0-9-]{1,50}(:reverse)?$/i.test(key) && isMap(r)
        && int(r.box, 0, 5) && int(r.count, 0, 1e6) && int(r.at, 1, now + 300000) && int(r.due, 1, now + 400 * 86400000))
      .map(([key, {box, count, at, due}]) => [key, {box, count, at, due}]));
  }
  if (isMap(body.legacy)) {
    const legacy = {};
    if (int(body.legacy.totalSessions, 0, 1e6)) legacy.totalSessions = body.legacy.totalSessions;
    if (int(body.legacy.bestSequenceLength, 0, 1e6)) legacy.bestSequenceLength = body.legacy.bestSequenceLength;
    if (Object.keys(legacy).length) change.legacy = legacy;
  }
  if (typeof body.preferences?.offers === 'boolean') change.preferences = {offers: body.preferences.offers, updatedAt: now};
  return Object.keys(change).length ? change : null;
}

async function load(sql, userId) {
  const [existing] = await sql`SELECT state,version FROM mnemonix_training WHERE user_id=${userId}`;
  if (existing) return existing;
  const [legacy] = await sql`SELECT items,metrics FROM mnemonix_profiles WHERE user_id=${userId}`;
  const state = legacy ? {...emptyProgress(), ...fromLegacy(legacy.items, legacy.metrics)} : emptyProgress();
  await sql`INSERT INTO mnemonix_training(user_id,state) VALUES (${userId},${JSON.stringify(state)}::jsonb) ON CONFLICT DO NOTHING`;
  const [created] = await sql`SELECT state,version FROM mnemonix_training WHERE user_id=${userId}`;
  return created;
}

async function update(sql, user, body, res) {
  const userId = user.id;
  if (!UUID.test(body.id)) return json(res, 400, {error: 'Alteração inválida.'});
  const change = cleanChange(body);
  if (!change) return json(res, 400, {error: 'Dados de progresso inválidos.'});
  for (let i = 0; i < 5; i++) {
    const [previous] = await sql`SELECT 1 FROM mnemonix_training_writes WHERE user_id=${userId} AND operation_id=${body.id}`;
    const data = await load(sql, userId);
    if (previous) return json(res, 200, {state: data.state});
    // B12/B13: reler o entitlement a cada tentativa (nunca o snapshot da
    // sessao) e serializar a escrita com transicoes via guarda atomica.
    const [entitlement] = await sql`SELECT plan,period_end,auth_version FROM mnemonix_entitlements WHERE user_id=${userId}`;
    const quota = quotaDecision({entitlement: entitlement ?? null, texts: data.state?.library?.texts, change: change.textChange});
    if (!quota.ok) return json(res, 409, {
      error: 'Limite do plano atingido. Seu rascunho foi preservado neste dispositivo.',
      code: quota.code, reason: quota.reason, plan: quota.plan, limits: {...quota.limits}, usage: quota.usage
    });
    const state = applyChange(data.state, change);
    const guardNeeded = Boolean(change.textChange?.doc) && !quota.stale;
    const reliedPremium = guardNeeded
      && !checkQuota({plan: 'free', texts: data.state?.library?.texts, change: change.textChange}).ok;
    const statement = trainingWriteStatement({
      userId, operationId: body.id, version: data.version, state,
      entitlement: guardNeeded ? (entitlement ?? null) : undefined, reliedPremium
    });
    const [saved] = await sql.query(statement.text, statement.params);
    if (saved) {
      await recordServerEvent(sql, {name: 'first_sync', userId});
      const training = change.event || change.events?.[0];
      if (training) await recordServerEvent(sql, {name: 'training_activity_day', userId, module: training.mode});
      return json(res, 200, {state: saved.state});
    }
  }
  return json(res, 409, {error: 'O progresso mudou em outro dispositivo. Tente sincronizar novamente.'});
}
export default async function handler(req, res) {
  try {
    if (!hasDatabase()) return json(res, 503, {error: 'A sincronização está indisponível.'});
    if (req.method !== 'GET' && req.method !== 'POST') return json(res, 405, {error: 'Método não permitido.'});
    if (req.method === 'POST' && !sameOrigin(req)) return json(res, 403, {error: 'Origem inválida.'});
    await ensureDatabase();
    const user = await currentUser(req);
    if (!user) return json(res, 401, {error: 'Sua sessão expirou. Entre novamente.'});
    if (!user.terms) return json(res, 403, {error: 'Aceite os termos para continuar.'});
    const sql = database();
    if (req.method === 'GET') {
      const {state} = await load(sql, user.id);
      return json(res, 200, {state});
    }
    const body = bodyOf(req);
    if (body.action === 'privacy') {
      const kind = body.kind;
      const details = clean(body.details, 1000);
      if (!['access', 'correction', 'deletion', 'other'].includes(kind) || !details) return json(res, 400, {error: 'Confira os dados da solicitação.'});
      const [record] = await sql`INSERT INTO mnemonix_privacy_requests(user_id,kind,details)
        SELECT ${user.id},${kind},${details} WHERE NOT EXISTS (
          SELECT 1 FROM mnemonix_privacy_requests WHERE user_id=${user.id} AND requested_at>now()-interval '5 minutes')
        RETURNING id`;
      return record ? json(res, 201, {message: 'Solicitação registrada.', id: record.id})
        : json(res, 429, {error: 'Uma solicitação foi registrada recentemente. Aguarde antes de enviar outra.'});
    }
    return await update(sql, user, body, res);
  } catch (error) {
    console.error('mnemonix.data', error.code || error.name);
    return json(res, 503, {error: 'A sincronização está indisponível. Tente novamente.'});
  }
}
