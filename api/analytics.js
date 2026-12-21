import {database, ensureDatabase, hasDatabase} from './_db.js';
import {bodyOf, json, sameOrigin} from './_http.js';
import {currentUser} from './_session.js';
import {analyticsConsent, analyticsEnabled, cleanClientEvents, recordClientEvents, setAnalyticsConsent} from './_analytics.js';

const buckets = new Map();
function rateLimited(req) {
  const ip = String(req.headers['x-vercel-forwarded-for'] || req.socket?.remoteAddress || 'unknown').split(',')[0].trim();
  const minute = Math.floor(Date.now() / 60000);
  const key = `${minute}:${ip}`;
  const count = (buckets.get(key) || 0) + 1;
  buckets.set(key, count);
  if (buckets.size > 1000) {
    for (const old of buckets.keys()) if (!old.startsWith(`${minute}:`)) buckets.delete(old);
  }
  return count > 60;
}

export default async function handler(req, res) {
  // Default OFF: no database access, no schema creation and no collection.
  if (!analyticsEnabled()) return json(res, 200, {enabled: false, consent: false});
  if (req.method !== 'GET' && req.method !== 'POST') return json(res, 405, {error: 'Método não permitido.'});
  if (req.method === 'POST' && !sameOrigin(req)) return json(res, 403, {error: 'Origem inválida.'});
  if (!hasDatabase()) return json(res, 200, {});
  try {
    await ensureDatabase();
    const sql = database();
    const user = await currentUser(req);
    if (req.method === 'GET') {
      return json(res, 200, {enabled: true, consent: user ? await analyticsConsent(sql, user.id) : false});
    }
    if (rateLimited(req)) return json(res, 429, {error: 'Muitas solicitações.'});
    const body = bodyOf(req);
    if (body.action === 'consent') {
      if (!user) return json(res, 401, {error: 'Sua sessão expirou. Entre novamente.'});
      if (typeof body.enabled !== 'boolean' || Object.keys(body).some(key => !['action', 'enabled'].includes(key))) {
        return json(res, 400, {error: 'Preferência inválida.'});
      }
      const saved = await setAnalyticsConsent(sql, user.id, body.enabled);
      return json(res, saved ? 200 : 503, {consent: saved ? body.enabled : false});
    }
    const events = cleanClientEvents(body);
    if (!events) return json(res, 400, {error: 'Evento inválido.'});
    await recordClientEvents(sql, events, user?.id || null);
    return json(res, 200, {});
  } catch {
    // Analytics must never break the product surface.
    return json(res, 200, {});
  }
}
