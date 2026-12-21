const OPT_IN_KEY = 'mnemolume_analytics_opt_in_v1';
const MAX_QUEUE = 20;
let queue = [];
let timer = null;

export const analyticsOptedIn = () => {
  try { return localStorage.getItem(OPT_IN_KEY) === '1'; } catch { return false; }
};

export function setAnalyticsOptIn(enabled) {
  try {
    if (enabled) localStorage.setItem(OPT_IN_KEY, '1');
    else localStorage.removeItem(OPT_IN_KEY);
  } catch {}
  if (!enabled) queue = [];
}

async function flush() {
  timer = null;
  if (!analyticsOptedIn() || !queue.length) return;
  const events = queue.splice(0, MAX_QUEUE);
  try {
    await fetch('/api/analytics', {
      method: 'POST',
      credentials: 'same-origin',
      keepalive: true,
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({events})
    });
  } catch {
    // Fire-and-forget: analytics loss is acceptable; product flow is not.
  }
}

export function trackAnalytics(name, details = {}) {
  if (!analyticsOptedIn() || queue.length >= MAX_QUEUE) return;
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
