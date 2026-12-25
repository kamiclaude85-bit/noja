'use strict';
// Wraps a TrueType file as WOFF2 (tables stored untransformed). The updater of the online panel takes .woff2, not .ttf.
//   node tools/ttf-to-woff2.js public/fonts/Peyda-Medium.ttf
const fs = require('node:fs');
const zlib = require('node:zlib');
const src = process.argv[2];
const b = fs.readFileSync(src);
const num = b.readUInt16BE(4);
const tables = Array.from({ length: num }, (_, i) => {
  const o = 12 + i * 16;
  const at = b.readUInt32BE(o + 8);
  const len = b.readUInt32BE(o + 12);
  return { tag: b.toString('latin1', o, o + 4), data: b.subarray(at, at + len) };
}).filter((t) => t.tag !== 'DSIG');
// «loca» has to follow «glyf»
const loca = tables.findIndex((t) => t.tag === 'loca');
if (loca >= 0) { const [t] = tables.splice(loca, 1); tables.splice(tables.findIndex((x) => x.tag === 'glyf') + 1, 0, t); }
const base128 = (n) => { const out = [n & 127]; for (let v = Math.floor(n / 128); v; v = Math.floor(v / 128)) out.unshift((v & 127) | 128); return Buffer.from(out); };
const dir = Buffer.concat(tables.map((t) => Buffer.concat([
  Buffer.from([63 | ((t.tag === 'glyf' || t.tag === 'loca' ? 3 : 0) << 6)]), Buffer.from(t.tag, 'latin1'), base128(t.data.length)])));
const raw = Buffer.concat(tables.map((t) => t.data));
const body = zlib.brotliCompressSync(raw, { params: { [zlib.constants.BROTLI_PARAM_MODE]: zlib.constants.BROTLI_MODE_FONT, [zlib.constants.BROTLI_PARAM_QUALITY]: 11 } });
const head = Buffer.alloc(48);
head.write('wOF2', 0, 'latin1');
b.copy(head, 4, 0, 4); // flavor
head.writeUInt32BE(48 + dir.length + body.length, 8);
head.writeUInt16BE(tables.length, 12);
head.writeUInt32BE(12 + 16 * tables.length + tables.reduce((a, t) => a + ((t.data.length + 3) & ~3), 0), 16);
head.writeUInt32BE(body.length, 20);
head.writeUInt16BE(1, 24);
const out = src.replace(/\.[ot]tf$/i, '.woff2');
fs.writeFileSync(out, Buffer.concat([head, dir, body]));
console.log(out, fs.statSync(out).size);
