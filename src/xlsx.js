/*
 * A small .xlsx reader (no library): the first sheet as rows of strings/numbers.
 * An .xlsx is a zip of XML files; this reads the zip's central directory, inflates the two files
 * it needs (sharedStrings.xml and the first worksheet) and reads their cells.
 * Works in the browser (DecompressionStream) and in Node (zlib).
 */
(function (root) {
  'use strict';

  const u16 = (b, o) => b[o] | (b[o + 1] << 8);
  const u32 = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
  const utf8 = (b) => new TextDecoder('utf-8').decode(b);

  /** name → { method, offset, csize } of every file in the zip. */
  function zipEntries(b) {
    let eocd = -1;
    for (let i = b.length - 22; i >= Math.max(0, b.length - 70000); i--) if (u32(b, i) === 0x06054b50) { eocd = i; break; }
    if (eocd < 0) throw new Error('فایل اکسل (xlsx) معتبر نیست.');
    const n = u16(b, eocd + 10);
    let p = u32(b, eocd + 16);
    const out = new Map();
    for (let i = 0; i < n; i++) {
      if (u32(b, p) !== 0x02014b50) break;
      const method = u16(b, p + 10);
      const csize = u32(b, p + 20);
      const nlen = u16(b, p + 28);
      const xlen = u16(b, p + 30);
      const clen = u16(b, p + 32);
      const offset = u32(b, p + 42);
      out.set(utf8(b.subarray(p + 46, p + 46 + nlen)), { method, offset, csize });
      p += 46 + nlen + xlen + clen;
    }
    return out;
  }

  async function inflateRaw(data) {
    if (typeof module !== 'undefined' && module.exports && typeof require === 'function') {
      return new Uint8Array(require('node:zlib').inflateRawSync(data));
    }
    const ds = new DecompressionStream('deflate-raw');
    const stream = new Blob([data]).stream().pipeThrough(ds);
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }

  async function readEntry(b, e) {
    const nlen = u16(b, e.offset + 26);
    const xlen = u16(b, e.offset + 28);
    const start = e.offset + 30 + nlen + xlen;
    const data = b.subarray(start, start + e.csize);
    if (e.method === 0) return utf8(data);
    if (e.method === 8) return utf8(await inflateRaw(data));
    throw new Error('فشرده‌سازی این فایل اکسل پشتیبانی نمی‌شود.');
  }

  const unesc = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d)).replace(/&amp;/g, '&');
  const textOf = (xml) => unesc(Array.from(xml.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)).map((m) => m[1]).join(''));
  /** «C12» → 2 (column index). */
  function colOf(ref) {
    const m = /^([A-Z]+)/.exec(ref || '');
    if (!m) return null;
    let n = 0;
    for (const ch of m[1]) n = n * 26 + (ch.charCodeAt(0) - 64);
    return n - 1;
  }

  /** The first sheet: array of rows, each an array of cell values (string, number or ''). */
  async function readXlsx(bytes) {
    const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    const files = zipEntries(b);
    const strings = files.has('xl/sharedStrings.xml')
      ? Array.from((await readEntry(b, files.get('xl/sharedStrings.xml'))).matchAll(/<si>([\s\S]*?)<\/si>/g)).map((m) => textOf(m[1]))
      : [];
    const sheetName = files.has('xl/worksheets/sheet1.xml') ? 'xl/worksheets/sheet1.xml' : Array.from(files.keys()).find((k) => /^xl\/worksheets\/[^/]+\.xml$/.test(k));
    if (!sheetName) throw new Error('در این فایل اکسل برگه‌ای پیدا نشد.');
    const xml = await readEntry(b, files.get(sheetName));
    const rows = [];
    for (const r of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
      const row = [];
      let next = 0;
      for (const c of r[1].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const attrs = c[1];
        const body = c[2] || '';
        const ref = (/\br="([A-Z]+\d+)"/.exec(attrs) || [])[1];
        const col = ref ? colOf(ref) : next;
        const type = (/\bt="([^"]+)"/.exec(attrs) || [])[1] || '';
        const v = (/<v>([\s\S]*?)<\/v>/.exec(body) || [])[1];
        let val = '';
        if (type === 's') val = v != null ? strings[+v] || '' : '';
        else if (type === 'inlineStr') val = textOf(body);
        else if (type === 'str' || type === 'b' || type === 'e') val = v != null ? unesc(v) : '';
        else if (v != null) { const n = Number(v); val = Number.isFinite(n) ? n : unesc(v); }
        while (row.length < col) row.push('');
        row[col] = val;
        next = col + 1;
      }
      rows.push(row);
    }
    return rows;
  }

  /** Rows → objects keyed by the header row (trimmed, lower-case). */
  function rowsToObjects(rows) {
    if (!rows.length) return [];
    const head = rows[0].map((h) => String(h || '').trim().toLowerCase());
    return rows.slice(1).filter((r) => r.some((v) => v !== '' && v != null)).map((r) => {
      const o = {};
      head.forEach((k, i) => { if (k) o[k] = r[i] == null ? '' : r[i]; });
      return o;
    });
  }

  /** An Excel date (days since 1899-12-30, Tehran local time) → ms. Text dates are read too. */
  function excelTime(v, tzMinutes = 210) {
    if (typeof v === 'number' && v > 20000 && v < 80000) return Math.round((v - 25569) * 864e5 - tzMinutes * 60000);
    if (typeof v === 'string' && v.trim()) { const t = Date.parse(v); if (Number.isFinite(t)) return t; }
    return null;
  }

  const api = { readXlsx, rowsToObjects, excelTime };
  root.NojaXlsx = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
