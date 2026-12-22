const OPT_IN_KEY = 'mnemolume_analytics_opt_in_v1';
const MAX_QUEUE = 20;
let queue = [];
let timer = null;
// Inert until the server confirms collection is enabled. The default
// (server flag OFF, request failure, or status not yet known) shows no
// analytics UI, stores no opt-in and queues/sends no events.
let serverEnabled = false;
let statusPromise = null;

export const analyticsAvailable = () => serverEnabled;

export const analyticsOptedIn = () => {
  try { return localStorage.getItem(OPT_IN_KEY) === '1'; } catch { return false; }
};

function clearQueue() {
  queue = [];
  if (timer) clearTimeout(timer);
  timer = null;
}

export function initAnalytics() {
  if (!statusPromise) {
    statusPromise = (async () => {
      try {
        const response = await fetch('/api/analytics', {
          credentials: 'same-origin',
          headers: {Accept: 'application/json'}
        });
        const data = response.ok ? await response.json().catch(() => null) : null;
        serverEnabled = data?.enabled === true;
      } catch {
        serverEnabled = false;
      }
      if (!serverEnabled) clearQueue();
      return serverEnabled;
    })();
  }
  return statusPromise;
}

export function setAnalyticsOptIn(enabled) {
  if (enabled && !serverEnabled) return false;
  try {
    if (enabled) localStorage.setItem(OPT_IN_KEY, '1');
    else localStorage.removeItem(OPT_IN_KEY);
  } catch {}
  if (!enabled) clearQueue();
  return true;
}

async function flush() {
  timer = null;
  if (!serverEnabled || !analyticsOptedIn() || !queue.length) return;
  const events = queue.splice(0, MAX_QUEUE);
  try {
    const response = await fetch('/api/analytics', {
      method: 'POST',
      credentials: 'same-origin',
      keepalive: true,
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({events})
    });
    const data = await response.json().catch(() => null);
    if (data?.enabled === false) {
      serverEnabled = false;
      clearQueue();
    }
  } catch {
    // Fire-and-forget: analytics loss is acceptable; product flow is not.
  }
}

export function trackAnalytics(name, details = {}) {
  if (!serverEnabled || !analyticsOptedIn() || queue.length >= MAX_QUEUE) return;
  const event = {name, eventId: crypto.randomUUID()};
  if (details.module) event.module = details.module;
  if (details.route) event.route = details.route;
  queue.push(event);
  if (!timer) timer = setTimeout(flush, 30000);
}

export function flushAnalytics() {
  if (timer) clearTimeout(timer);
  void flush();
}

if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flushAnalytics();
  });
}
