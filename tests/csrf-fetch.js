'use strict';
// Test helper: the panel's own client sends X-CSRF-Token on every change. The host tests use raw cookies,
// so this wraps fetch the same way: a signed-in (cookie) POST/PUT/DELETE to /api/ gets the session's token.
// A request that sets the header itself (even empty) is left alone, so the guard can be tested.
const real = globalThis.fetch;
const tokens = new Map();
globalThis.fetch = async function csrfFetch(url, opts = {}) {
  const u = String(url);
  const method = String(opts.method || 'GET').toUpperCase();
  const h = opts.headers || {};
  const lower = Object.fromEntries(Object.entries(h).map(([k, v]) => [k.toLowerCase(), v]));
  if (method !== 'GET' && method !== 'HEAD' && /\/api\//.test(u) && !/\/api\/session/.test(u)
      && lower.cookie && !('x-csrf-token' in lower) && !('x-radyab-key' in lower)) {
    let t = tokens.get(lower.cookie);
    if (!t) {
      const base = u.slice(0, u.indexOf('/api/') + 5);
      const r = await real(base + 'me', { headers: { cookie: lower.cookie } });
      t = ((await r.json().catch(() => ({}))).csrf) || '';
      if (t) tokens.set(lower.cookie, t);
    }
    if (t) opts = { ...opts, headers: { ...h, 'x-csrf-token': t } };
  }
  return real(url, opts);
};
module.exports = {};
