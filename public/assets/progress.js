import {applyTextChange, cleanDoc} from './place-engine.js';
import { emptyProgress, MAJOR, MODES } from './training.js';

const GUEST_KEY = 'mnemonix_local_v2';
const LEGACY_KEYS = ['mnemonix_data_v6', 'mnemonix_data_v5', 'mnemonix_data_v4', 'mnemonix_data_v3'];
export function fromLegacy(value, metrics) {
  const pairs = {};
  const reviews = {};
  for (const item of Array.isArray(value) ? value : []) {
    if (!item || !Object.hasOwn(MAJOR, item.numberValue)) continue;
    const key = item.numberValue;
    const savedWord = item.customWord || (item.isCustomized ? item.activeWord : '');
    const word = typeof savedWord === 'string' ? savedWord.slice(0, 100) : '';
    const hint = typeof item.imageHint === 'string' ? item.imageHint.slice(0, 500) : '';
    if (word || hint) pairs[key] = {word, hint};
    const at = new Date(item.lastReviewedAt || 0).getTime();
    if (at > 0) reviews['major:' + key] = {at, due: at, box: Math.min(5, Number(item.masteryLevel) || 0), count: Number(item.reviewCount) || 0};
  }
  const result = {reviews, library: {major: pairs}};
  if (metrics && typeof metrics === 'object') result.legacy = metrics;
  return result;
}
function readStorage(key) {
  try { return JSON.parse(localStorage.getItem(key)); } catch { return null; }
}
function writeStorage(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); return true; } catch { return false; }
}

export async function request(path, body) {
  const response = await fetch('/api/' + path, {
    credentials: 'same-origin',
    ...(body && {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body)})
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(payload.error || 'Não foi possível concluir. Tente novamente.'), {status: response.status, code: payload.code, payload});
  return payload;
}

export function loadGuest() {
  const existing = readStorage(GUEST_KEY);
  if (existing?.events && existing?.library && existing?.reviews) return {...emptyProgress(), ...existing};
  const items = LEGACY_KEYS.map(readStorage).find(Array.isArray);
  return {...emptyProgress(), ...fromLegacy(items, readStorage('mnemonix_metrics_v1'))};
}
export const syncKey = user => 'mnemonix_pending_' + user.id;
export const accountCopyKey = user => 'mnemonix_account_' + user.id;
export const getPending = user => readStorage(syncKey(user)) || [];
export const putPending = (user, value) => writeStorage(syncKey(user), value);
export const getAccountCopy = user => readStorage(accountCopyKey(user));
export const putAccountCopy = (user, value) => writeStorage(accountCopyKey(user), value);
export const saveGuest = data => writeStorage(GUEST_KEY, data);
export function clearAccountLocal(user, {discardPending = false} = {}) {
  if (!user?.id) return {pendingKept: 0};
  const pending = getPending(user);
  try { localStorage.removeItem(accountCopyKey(user)); } catch {}
  if (discardPending || !pending.length) {
    try { localStorage.removeItem(syncKey(user)); } catch {}
    return {pendingKept: 0};
  }
  return {pendingKept: pending.length};
}

const UUID = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const isMap = value => value && typeof value === 'object' && !Array.isArray(value);
const int = (value, low, high) => Number.isInteger(value) && value >= low && value <= high;
const cleanText = (value, max) => typeof value === 'string' ? value.trim().slice(0, max) : '';

function cleanLegacyMetrics(value) {
  if (!isMap(value)) return undefined;
  const out = {};
  if (int(value.totalSessions, 0, 1e6)) out.totalSessions = value.totalSessions;
  if (int(value.bestSequenceLength, 0, 1e6)) out.bestSequenceLength = value.bestSequenceLength;
  return Object.keys(out).length ? out : undefined;
}

export function parseBackup(parsed, now = Date.now()) {
  const legacyItems = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.items) ? parsed.items : null;
  if (legacyItems) {
    if (!legacyItems.some(item => item && typeof item.numberValue === 'string')) return null;
    const legacy = fromLegacy(legacyItems);
    return {kind: 'legacy', state: {...emptyProgress(), ...legacy}, skipped: 0};
  }
  if (!isMap(parsed) || parsed.schemaVersion !== 3 || !isMap(parsed.state)) return null;

  const source = parsed.state;
  const state = emptyProgress();
  let skipped = 0;

  const seenEvents = new Set();
  for (const event of Array.isArray(source.events) ? source.events.slice(0, 10000) : []) {
    if (!isMap(event) || !UUID.test(event.id) || seenEvents.has(event.id) || !Object.hasOwn(MODES, event.mode)
      || !int(event.total, 1, 52) || !int(event.correct, 0, event.total) || !int(event.level, 1, 5)
      || !int(event.seconds, 0, 86400) || !int(event.at, 1, now + 300000)) { skipped++; continue; }
    seenEvents.add(event.id);
    const {id, mode, correct, total, level, seconds, at} = event;
    state.events.push({id, mode, correct, total, level, seconds, at});
  }

  if (isMap(source.reviews)) {
    for (const [key, review] of Object.entries(source.reviews).slice(0, 900)) {
      if (!/^(major|dominic|study):[a-z0-9-]{1,50}(:reverse)?$/i.test(key) || !isMap(review)
        || !int(review.box, 0, 5) || !int(review.count, 0, 1e6)
        || !int(review.at, 1, now + 300000) || !int(review.due, 1, now + 400 * 86400000)) { skipped++; continue; }
      state.reviews[key] = {box: review.box, count: review.count, at: review.at, due: review.due};
    }
  }

  const library = isMap(source.library) ? source.library : {};
  if (isMap(library.major)) {
    state.library.major = Object.fromEntries(Object.entries(library.major)
      .filter(([key, value]) => Object.hasOwn(MAJOR, key) && isMap(value))
      .map(([key, value]) => [key, {word: cleanText(value.word, 100), hint: cleanText(value.hint, 500)}]));
  }
  if (isMap(library.dominic)) {
    state.library.dominic = Object.fromEntries(Object.entries(library.dominic)
      .filter(([key, pair]) => /^\d{2}$/.test(key) && Array.isArray(pair) && pair.length === 2)
      .map(([key, pair]) => [key, pair.map(value => cleanText(value, 80))])
      .filter(([, pair]) => pair.every(Boolean)));
  }
  if (Array.isArray(library.places)) {
    state.library.places = library.places.slice(0, 15).map(value => cleanText(value, 75)).filter(Boolean);
  }
  if (Array.isArray(library.study)) {
    state.library.study = library.study.slice(0, 200)
      .filter(card => isMap(card) && UUID.test(card.id))
      .map(card => ({id: card.id, front: cleanText(card.front, 300), back: cleanText(card.back, 500)}))
      .filter(card => card.front && card.back);
  }
  if (isMap(library.texts)) {
    state.library.texts = {};
    for (const [id, value] of Object.entries(library.texts).slice(0, 200)) {
      if (!UUID.test(id) || !isMap(value) || !int(value.updated, 1, now + 300000)) { skipped++; continue; }
      const doc = value.doc === null ? null : cleanDoc(value.doc, Math.max(now, value.updated));
      if (value.doc !== null && (!doc || doc.updated !== value.updated)) { skipped++; continue; }
      state.library.texts[id] = {updated: value.updated, doc};
    }
  }

  const legacy = cleanLegacyMetrics(source.legacy);
  if (legacy) state.legacy = legacy;
  // Preferences/consent are intentionally not imported from a backup file.
  return {kind: 'v3', state, skipped};
}

export function applyChange(data, change) {
  if (change.textChange) applyTextChange(data,change.textChange);
  const incomingEvents = change.events || (change.event ? [change.event] : []);
  if (incomingEvents.length) {
    const known = new Set(data.events.map(event => event.id));
    for (const event of incomingEvents) {
      if (!known.has(event.id)) { data.events.push(event); known.add(event.id); }
    }
  }
  if (change.reviews) {
    for (const [id, review] of Object.entries(change.reviews)) {
      if (!data.reviews[id] || data.reviews[id].at <= review.at) data.reviews[id] = review;
    }
  }
  if (change.library) {
    for (const key of ['major', 'dominic']) {
      if (change.library[key]) data.library[key] = {...data.library[key], ...change.library[key]};
    }
    for (const key of ['places', 'study']) {
      if (change.library[key]) data.library[key] = change.library[key];
    }
  }
  if (change.preferences) data.preferences = {...data.preferences, ...change.preferences};
  if (change.legacy && !data.legacy) data.legacy = change.legacy;
  return data;
}
