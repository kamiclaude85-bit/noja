// Builds نقشه-کد.md: function names + start lines of the big code files.
// Run:  node tools/make-codemap.js   (only reads code; writes only نقشه-کد.md)
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const MIN_LINES = 300;
const dirs = ['src', 'public', 'host', 'host/lib', 'tools'];
const re = [
  /^\s*(?:async\s+)?function\s*\*?\s*([\w$]+)\s*\(/,
  /^\s*(?:const|let|var)\s+([\w$]+)\s*=\s*(?:async\s*)?(?:function\b|\([^)]*\)\s*=>|[\w$]+\s*=>)/,
  /^\s*(?:public\s+|private\s+|protected\s+)?(?:static\s+)?function\s+([\w$]+)\s*\(/,
  /^\s*(?:async\s+)?([\w$]+)\s*\([^)]*\)\s*\{\s*$/,
];
const skip = new Set(['if', 'for', 'while', 'switch', 'catch', 'function', 'return']);
const out = [];
for (const d of dirs) {
  const dir = path.join(root, d);
  if (!fs.existsSync(dir)) continue;
  for (const f of fs.readdirSync(dir).sort()) {
    if (!/\.(js|php)$/.test(f)) continue;
    const p = path.join(dir, f);
    if (!fs.statSync(p).isFile()) continue;
    const lines = fs.readFileSync(p, 'utf8').split(/\r?\n/);
    if (lines.length < MIN_LINES) continue;
    const found = [];
    lines.forEach((ln, i) => {
      for (const r of re) {
        const m = ln.match(r);
        if (m && !skip.has(m[1])) { found.push(`${m[1]}:${i + 1}`); break; }
      }
    });
    out.push(`| ${d}/${f} | ${lines.length} | ${found.join(' ، ') || '-'} |`);
  }
}
const head = '<!-- ساخت دوباره: node tools/make-codemap.js (فقط می‌خواند؛ فقط همین فایل را می‌نویسد) -->\n' +
  '# نقشه کد\nفایل‌های بالای ' + MIN_LINES + ' خط: نام تابع:شمارهٔ خط شروع.\n\n' +
  '| فایل | خط | تابع‌ها |\n|---|---|---|\n';
fs.writeFileSync(path.join(root, 'نقشه-کد.md'), head + out.join('\n') + '\n');
console.log('نقشه-کد.md ساخته شد؛ فایل‌ها:', out.length);
