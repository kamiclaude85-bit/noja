/*
 * Errors in the page are sent to the panel's error log (host: /api/log-error, saved cleaned of anything private).
 * At most 20 a minute and each different one once; logging never gets in the way (every failure here is silent).
 */
(() => {
  const seen = new Set();
  let sent = 0;
  let minute = 0;
  const report = (message, file, line) => {
    try {
      const now = Math.floor(Date.now() / 60000);
      if (now !== minute) { minute = now; sent = 0; }
      const text = String(message || '').slice(0, 600);
      const key = `${text}|${file}|${line}`;
      if (!text || seen.has(key) || sent >= 20 || seen.size > 200) return;
      seen.add(key);
      sent++;
      const path = String(file || '').replace(/[?#].*$/, '').split('/').pop();
      fetch('/api/log-error', { method: 'POST', headers: { 'content-type': 'application/json', 'x-csrf-token': (typeof csrfToken === 'string' ? csrfToken : '') }, body: JSON.stringify({ message: text, path, line: Number(line) || 0 }), keepalive: true }).catch(() => {});
    } catch (_) { /* silent */ }
  };
  window.addEventListener('error', (e) => report(e.message, e.filename, e.lineno));
  window.addEventListener('unhandledrejection', (e) => {
    const r = e.reason;
    report(r && r.message ? r.message : String(r), (r && r.stack && (/([\w.-]+\.js):(\d+)/.exec(r.stack) || [])[1]) || '', (r && r.stack && (/([\w.-]+\.js):(\d+)/.exec(r.stack) || [])[2]) || 0);
  });
})();
