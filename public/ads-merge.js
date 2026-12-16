'use strict';
// The full reload of the live ads must not throw the archive away: archived entries (tokens the new live answer does not hold) stay; live entries win.
(function (root) {
  function keepArchive(prev, liveAds) {
    const m = new Map((liveAds || []).map((a) => [a.token, a]));
    if (prev) for (const [t, a] of prev) if (!m.has(t)) m.set(t, a);
    return m;
  }
  const api = { keepArchive };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.AdsMerge = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
