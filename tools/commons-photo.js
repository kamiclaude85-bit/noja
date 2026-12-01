/*
 * A photo for a car model that has none in media/cars, from Wikimedia Commons — only files in the
 * public domain (or CC0), so they can be used on Instagram with no credit or licence trouble.
 * The model's English name comes from Divar's catalog (its address: «hyundai/sonata-yf» →
 * "hyundai sonata yf"). The best match is a large landscape photo of the outside of the car
 * (not the interior, the engine or a detail). It is saved as media/cars/<model>.jpg and noted in
 * media/cars/sources.txt, so it can be checked and replaced.
 *
 *   node tools/commons-photo.js "هیوندای سوناتا YF"
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const P = require('../src/parser');

const ROOT = path.join(__dirname, '..');
const CARS_DIR = path.join(ROOT, 'media', 'cars');
const UA = 'RadyabBot/1.0 (car price stories; photo lookup)';
const API = 'https://commons.wikimedia.org/w/api.php';

/** The catalog's English address of a model: "hyundai sonata yf", or null. */
function englishName(modelKey) {
  const cat = JSON.parse(fs.readFileSync(path.join(ROOT, 'public', 'divar-cars.json'), 'utf8'));
  let best = null;
  for (const b of cat.brands || []) {
    for (const m of [{ slug: '', fa: b.fa }, ...(b.models || [])]) {
      const fa = P.normalizeText(m.fa);
      if (fa === modelKey || fa.startsWith(`${modelKey} `)) {
        const name = `${b.slug} ${m.slug}`.replace(/[-_./]+/g, ' ').replace(/\s+/g, ' ').trim();
        if (!best || fa.length < best.len) best = { name, len: fa.length };
      }
    }
  }
  if (!best) return null;
  // as many words as the model's own name («saipa atlas e» → «saipa atlas»)
  return best.name.split(' ').slice(0, Math.max(2, modelKey.split(' ').length)).join(' ');
}

const SKIP = /interior|inside|cockpit|dashboard|dash|engine|motor|seat|wheel|rim|badge|logo|emblem|light|lamp|grille|detail|trunk|boot|rear|back|side|crash|accident|police|taxi|model|toy|drawing|sketch|interior/i;

async function api(params) {
  const u = `${API}?${new URLSearchParams({ format: 'json', origin: '*', ...params })}`;
  const r = await fetch(u, { headers: { 'user-agent': UA } });
  if (!r.ok) throw new Error(`Commons ${r.status}`);
  return r.json();
}

/** Finds, downloads and saves a public-domain photo. Returns { file, title, url } or null. */
async function commonsPhoto(modelLabel) {
  const key = P.modelOf({ brand: modelLabel }).key || P.normalizeText(modelLabel);
  const name = englishName(key);
  if (!name) return null;
  const j = await api({
    action: 'query', generator: 'search', gsrsearch: `${name} car`, gsrnamespace: '6', gsrlimit: '40',
    prop: 'imageinfo', iiprop: 'url|size|extmetadata|mime', iiurlwidth: '1600',
  });
  const words = name.split(' ').filter((w) => w.length > 1);
  const cands = [];
  for (const p of Object.values((j.query && j.query.pages) || {})) {
    const ii = p.imageinfo && p.imageinfo[0];
    if (!ii || !/jpeg/.test(ii.mime)) continue;
    const meta = ii.extmetadata || {};
    const lic = String((meta.LicenseShortName || {}).value || '').trim();
    // public domain first; else CC BY / CC BY-SA, which only ask for the photographer's name on
    // the post (make-story prints it on the frame); nothing with «NC» / «ND»
    const free = /public domain|cc0|^pd/i.test(lic);
    if (!free && !/^cc by(-sa)? [\d.]+$/i.test(lic)) continue;
    const artist = String((meta.Artist || {}).value || '').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim().slice(0, 40);
    const title = p.title.replace(/^File:/, '');
    const t = title.toLowerCase().replace(/[_-]+/g, ' ');
    if (SKIP.test(t)) continue;
    const hits = words.filter((w) => t.includes(w.toLowerCase())).length;
    if (hits < Math.min(words.length, 2)) continue;
    const ratio = ii.width / ii.height;
    if (ii.width < 1000 || ratio < 1.2 || ratio > 2.2) continue;
    // more of the model's words, a «front» shot, a bigger photo
    const score = (free ? 100 : 0) + hits * 10 + (/front|vorne|frontal/.test(t) ? 5 : 0) + Math.min(ii.width, 3000) / 1000;
    cands.push({ title, url: ii.thumburl || ii.url, small: ii.width <= 1600, score, credit: free ? '' : `${artist || 'Wikimedia Commons'} / ${lic.toUpperCase()}` });
  }
  cands.sort((a, b) => b.score - a.score);
  if (!cands.length) return null;
  // Wikimedia answers «429 too many» to some downloads (mostly full-size files): wait once as it
  // asks (or 10 s), then go on to the next best photo; three tries at most
  let best = null;
  let r = null;
  for (const c of cands.slice(0, 3)) {
    // a photo smaller than 1600 px has no 1600 px copy, and its full-size file is often refused:
    // its 960 px copy instead (one of Wikimedia's ready sizes)
    if (c.small) {
      const t = await api({ action: 'query', titles: `File:${c.title}`, prop: 'imageinfo', iiprop: 'url', iiurlwidth: '960' }).catch(() => null);
      const ti = t && Object.values((t.query && t.query.pages) || {})[0];
      if (ti && ti.imageinfo && ti.imageinfo[0].thumburl) c.url = ti.imageinfo[0].thumburl;
    }
    r = await fetch(c.url, { headers: { 'user-agent': UA } });
    if (r.status === 429) {
      await new Promise((ok) => setTimeout(ok, Math.min(60, Number(r.headers.get('retry-after')) || 10) * 1000));
      r = await fetch(c.url, { headers: { 'user-agent': UA } });
    }
    if (r.ok) { best = c; break; }
  }
  if (!best) throw new Error(`download ${r.status}: ${cands[0].title}`);
  fs.mkdirSync(CARS_DIR, { recursive: true });
  const file = path.join(CARS_DIR, `${modelLabel}.jpg`);
  fs.writeFileSync(file, Buffer.from(await r.arrayBuffer()));
  fs.appendFileSync(path.join(CARS_DIR, 'sources.txt'),
    `${modelLabel}.jpg — Wikimedia Commons «${best.title}», ${best.credit || 'public domain'} (found by the bot, check before posting)\nhttps://commons.wikimedia.org/wiki/File:${encodeURIComponent(best.title.replace(/ /g, '_'))}\n`);
  setCredit(`${modelLabel}.jpg`, best.credit);
  return { file, title: best.title, url: best.url, credit: best.credit };
}

// Photos that need their photographer named: media/cars/credits.json { "<file>": "name / CC BY-SA 4.0" }
const CREDITS = path.join(CARS_DIR, 'credits.json');
function credits() { try { return JSON.parse(fs.readFileSync(CREDITS, 'utf8')); } catch (_) { return {}; } }
function setCredit(file, credit) {
  const c = credits();
  if (credit) c[file] = credit; else delete c[file];
  fs.writeFileSync(CREDITS, JSON.stringify(c, null, 2));
}
// A photo taken from one of our own ads (tools/ad-photo.js) is labelled so in credits.json; it is never printed on the frame.
const AD_LABEL = 'عکس از آگهی کاربر';
/** The credit to print for a photo file, or ''. */
function creditFor(file) { const c = credits()[path.basename(file)] || ''; return c === AD_LABEL ? '' : c; }

/**
 * Where a photo in media/cars came from: 'ad' (an ad of ours), 'commons' (Wikimedia), or 'maker' (the
 * makers' own, or one you put there). A file you replaced by your own with the same name counts as yours.
 */
function sourceOf(file) {
  const name = path.basename(file);
  let ad = {};
  try { ad = JSON.parse(fs.readFileSync(path.join(CARS_DIR, 'ad-photos.json'), 'utf8')); } catch (_) { /* none */ }
  if (ad[name]) { try { if (fs.statSync(path.join(CARS_DIR, name)).size === ad[name].size) return 'ad'; } catch (_) { /* gone */ } return 'maker'; }
  if (credits()[name]) return 'commons';
  try { if (fs.readFileSync(path.join(CARS_DIR, 'sources.txt'), 'utf8').split('\n').some((l) => l.startsWith(`${name} — Wikimedia`))) return 'commons'; } catch (_) { /* none */ }
  return 'maker';
}

module.exports = { commonsPhoto, englishName, creditFor, setCredit, sourceOf, AD_LABEL };

if (require.main === module) {
  commonsPhoto(process.argv[2] || '').then((r) => console.log(r || 'no free photo found')).catch((e) => { console.error(e.message); process.exit(1); });
}
