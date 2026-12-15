/*
 * Instagram story: «today's price of a new car vs a used one», from the bot's own ads (used: the
 * usual market price of the trim and year) and Bama's daily new-car list (market price of the
 * newest year, same gearbox and engine).
 * Which cars (src/storypick.js): 3 of the 12 most advertised, in turn, and 2 «تازه‌ها» (more ads this
 * month than the month before, or asked for by buyers); never the same two days in a row. Only live
 * ads, the usual price of the panel. A car with no photo gets a frame with its name; the list of
 * those is in meta.json (shown on the story page).
 * Data: this PC's ads.json; older than two days (the bot is on another PC): the online panel's;
 * both old: no story, meta.json says «stale».
 *
 * Output (media/stories/<day>/): frame-1.png … one 1080×1920 image per car, and story.mp4 where
 * each car's bars grow and then hold (about 3.5 s a car).
 * Photos: the makers' own product photos in media/makers/<car>/.
 *
 *   node tools/make-story.js
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { execFileSync } = require('node:child_process');
const { chromium } = require('playwright-core');
const P = require('../src/parser');
const D = require('../src/deals');
const { cutPhoto } = require('./cut-photo');
const { commonsPhoto, creditFor, sourceOf } = require('./commons-photo');
const SP = require('../src/storypick');
const { candidates, pickCars } = SP;

const ROOT = path.join(__dirname, '..');
const DATA = path.join(ROOT, 'data');

// ---------- photos: media/cars/<model name>.jpg|png — the makers' own photos ----------
const CARS_DIR = path.join(ROOT, 'media', 'cars');
/** The photo of a model: the file named as the model (or as the longest start of its name). */
function photoFor(modelKey) {
  let best = null;
  for (const f of fs.existsSync(CARS_DIR) ? fs.readdirSync(CARS_DIR) : []) {
    if (/.cut.png$/.test(f) || !/.(jpe?g|png|webp|img)$/i.test(f)) continue;
    const k = P.normalizeText(f.replace(/.[^.]+$/, ''));
    if ((modelKey === k || modelKey.startsWith(`${k} `)) && (!best || k.length > best.k.length)) best = { k, file: path.join(CARS_DIR, f) };
  }
  return best && best.file;
}

const fa = (n) => Number(n).toLocaleString('fa-IR');
const faYear = (y) => Number(y).toLocaleString('fa-IR', { useGrouping: false });
const price = (n) => (n >= 1e9 ? `${(n / 1e9).toLocaleString('fa-IR', { maximumFractionDigits: 2 })} میلیارد` : `${fa(Math.round(n / 1e6))} میلیون`);

/** Bama's new-car list: today's if read in full, else the latest full one in the backups. */
function bamaItems(j) {
  const sr = j.searches;
  const hit = Array.isArray(sr) ? sr.find((x) => x.key === '__bama_prices') : sr && sr.__bama_prices;
  let bp = hit && hit.criteria && hit.criteria.bamaPrices;
  if (!bp || bp.partial || bp.items.length < 400) {
    const dir = path.join(DATA, 'backups');
    let files = [];
    try { files = fs.readdirSync(dir).filter((x) => x.endsWith('.json.gz')).sort().reverse(); } catch (_) { /* none */ }
    for (const f of files) {
      const b = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(dir, f))));
      const s = (b.searches || (b.db && b.db.searches) || {}).__bama_prices;
      const it = s && s.criteria && s.criteria.bamaPrices;
      if (it && it.items.length >= 400) { bp = it; break; }
    }
  }
  return bp ? bp.items : [];
}
const postsOf = (list) => list.filter((r) => r.post).map((r) => D.marketPost(r));

/** The bot's own key and the online panel's address (data/settings.json), or null. */
function cloudCfg() {
  try { const c = JSON.parse(fs.readFileSync(path.join(DATA, 'settings.json'), 'utf8')).cloud; return c && c.url && c.key ? c : null; } catch (_) { return null; }
}
/** The ads as the online panel has them (the bot's key; the bot may be on another PC). */
async function loadOnline() {
  const c = cloudCfg();
  if (!c) return null;
  const r = await fetch(`${c.url}api/bot/ads`, { headers: { 'x-radyab-key': c.key }, signal: AbortSignal.timeout(180000) });
  if (!r.ok) throw new Error(`online panel: ${r.status}`);
  const j = await r.json();
  return { posts: postsOf(j.ads || []), newItems: bamaItems(j), source: 'online' };
}
/** What buyers ask for (the leads' wanted models, no names), from the online panel; [] when out of reach. */
async function loadDemand() {
  const c = cloudCfg();
  if (!c) return [];
  try {
    const r = await fetch(`${c.url}api/leads/match-feed`, { headers: { 'x-radyab-key': c.key }, signal: AbortSignal.timeout(60000) });
    if (!r.ok) return [];
    const j = await r.json();
    const by = new Map();
    for (const l of j.leads || []) for (const m of (l.want && l.want.models) || []) { const e = by.get(m.label) || { label: m.label, keys: m.keys || [], n: 0 }; e.n++; by.set(m.label, e); }
    return Array.from(by.values());
  } catch (_) { return []; }
}

/**
 * The data of the story: this PC's ads.json, or — when that is older than two days (the bot is on
 * another PC) — the online panel's. { posts, newItems, dataAt, source, stale }.
 */
async function load(now = Date.now()) {
  let local = { posts: [], newItems: [], source: 'local' };
  try {
    const j = JSON.parse(fs.readFileSync(path.join(DATA, 'ads.json'), 'utf8'));
    local = { posts: postsOf(Object.values(j.ads || {})), newItems: bamaItems(j), source: 'local' };
  } catch (_) { /* none yet */ }
  let best = { ...local, dataAt: SP.dataAt(local.posts) };
  // this PC may hold only a small part of the ads (the bot works elsewhere, or its searches were cleared): the
  // online panel has the whole memory, so it is asked too when this PC has fewer than 4000 ads
  if (SP.isStale(best.dataAt, now) || local.posts.length < 4000) {
    try {
      const on = await loadOnline();
      if (on) {
        const at = SP.dataAt(on.posts);
        const older = SP.isStale(at, now) && !SP.isStale(best.dataAt, now); // the online set is old: keep this PC's fresh one
        if (!older && (at > (best.dataAt || 0) || on.posts.length > local.posts.length)) best = { ...on, dataAt: Math.max(at, best.dataAt || 0), newItems: on.newItems.length ? on.newItems : best.newItems };
      }
    } catch (e) { console.log(`online data: ${e.message}`); }
  }
  return { ...best, stale: SP.isStale(best.dataAt, now) };
}

module.exports = { pickCars, candidates, load, photoFor };

/**
 * The two bars of a frame, the same layout for every car (one look all through the video):
 *   made today:      used (this model year)  vs  new (Bama, today)
 *   no longer made:  this model year         vs  the nearest other model year
 *   neither:         a good buy (up to)      vs  the usual price
 */
function barsOf(car) {
  if (car.fresh) {
    return { h1: 'صفر یا کارکرده؟', badge: `کارکردهٔ ${faYear(car.year)} حدود ${fa(car.off)}٪ ارزان‌تر از صفر`,
      a: { v: car.used, lab: `کارکردهٔ ${faYear(car.year)}` }, b: { v: car.fresh, lab: `صفر ${faYear(car.freshYear)}` },
      foot: `کارکرده: قیمت معمول بازار از روی ${fa(car.n)} آگهی، بدنهٔ سالم<br>صفر: قیمت روز بازار (باما)` };
  }
  if (car.other) {
    const [lo, hi] = car.other.year < car.year ? [car.other, { year: car.year, used: car.used }] : [{ year: car.year, used: car.used }, car.other];
    const pc = Math.round((1 - lo.used / hi.used) * 100);
    return { h1: 'کدام مدل؟', badge: pc > 0 ? `مدل ${faYear(lo.year)} حدود ${fa(pc)}٪ ارزان‌تر از ${faYear(hi.year)}` : `مدل ${faYear(lo.year)} و ${faYear(hi.year)} هم‌قیمت‌اند`,
      a: { v: lo.used, lab: `کارکردهٔ ${faYear(lo.year)}` }, b: { v: hi.used, lab: `کارکردهٔ ${faYear(hi.year)}` },
      foot: `قیمت معمول بازار از روی ${fa(car.n + car.other.n)} آگهی، بدنهٔ سالم — این مدل دیگر صفر فروخته نمی‌شود` };
  }
  return { h1: 'قیمت روز کارکرده', badge: `مدل ${faYear(car.year)}`,
    a: { v: car.buyGood, lab: 'خرید خوب تا' }, b: { v: car.used, lab: 'قیمت معمول' },
    foot: `از روی ${fa(car.n)} آگهی، بدنهٔ سالم${car.medKm ? `، کارکرد معمول ${fa(Math.round(car.medKm / 1000))} هزار` : ''}` };
}

function html(car, p, day) {
  const B = barsOf(car);
  const max = Math.max(B.a.v, B.b.v);
  const h = (v) => Math.round((v / max) * 380 * p);
  const photo = car.photoFile ? `file:///${car.photoFile.replace(/\\/g, '/')}` : '';
  const logo = `file:///${path.join(ROOT, 'media', 'brand', 'cargozin-logo-crop.png').replace(/\\/g, '/')}`;
  const fonts = `file:///${path.join(ROOT, 'public', 'fonts').replace(/\\/g, '/')}`;
  return `<!doctype html><html lang="fa" dir="rtl"><head><meta charset="utf-8"><style>
@font-face { font-family: V; src: url('${fonts}/Vazirmatn-UI-FD-Regular.woff2'); font-weight: 400; }
@font-face { font-family: V; src: url('${fonts}/Vazirmatn-UI-FD-Bold.woff2'); font-weight: 700; }
* { box-sizing: border-box; margin: 0; }
body { width: 1080px; height: 1920px; background: #fff; font-family: V; color: #111; display: flex; flex-direction: column; align-items: center; padding: 100px 80px 70px; overflow: hidden; }
.logo { height: 150px; margin: -30px 0 16px; }
.kicker { font-size: 38px; color: #555; }
h1 { font-size: 74px; font-weight: 700; color: #111; margin-top: 10px; text-align: center; line-height: 1.3; }
.photo { height: 470px; width: 100%; display: flex; align-items: center; justify-content: center; margin-top: 30px; }
.photo img { max-width: 100%; max-height: 100%; object-fit: contain; }
.photo.card img { width: 860px; height: 450px; object-fit: cover; border-radius: 36px; }
.photo.none { height: 470px; flex-direction: column; border: 4px solid #e3e8f0; border-radius: 36px; }
.bigname { font-size: 92px; font-weight: 700; text-align: center; line-height: 1.3; padding: 0 40px; }
.bigmaker { font-size: 44px; color: #5c6b84; margin-top: 12px; }
.approx { margin-top: 14px; font-size: 32px; color: #8a5a00; background: #fff6d6; border-radius: 999px; padding: 6px 28px; opacity: ${p}; }
.name { font-size: 62px; font-weight: 700; margin-top: 10px; }
.maker { font-size: 34px; color: #5c6b84; margin-top: 4px; }
.badge { margin-top: 26px; font-size: 40px; font-weight: 700; color: #d94f00; background: #fff0e6; border-radius: 999px; padding: 10px 34px; opacity: ${p}; }
.bars { flex: 1; width: 100%; display: flex; align-items: flex-end; justify-content: center; gap: 130px; padding-bottom: 0; }
.bar { display: flex; flex-direction: column; align-items: center; width: 250px; }
.val { font-size: 46px; font-weight: 700; white-space: nowrap; opacity: ${p}; }
.unit { font-size: 28px; color: #5c6b84; margin-bottom: 16px; opacity: ${p}; }
.col { width: 190px; border-radius: 22px 22px 0 0; }
.used .col { background: #ff6200; }
.new .col { background: #1c1c1c; }
.base { width: 100%; border-top: 3px solid #c9d1de; }
.labels { width: 100%; display: flex; justify-content: center; gap: 130px; }
.lab { width: 250px; text-align: center; font-size: 36px; font-weight: 700; margin-top: 18px; }
.foot { font-size: 27px; color: #7a879c; text-align: center; margin-top: 40px; line-height: 1.6; }
.credit { position: absolute; left: 0; right: 0; bottom: 22px; text-align: center; font: 20px Arial, sans-serif; color: #a3adbd; direction: ltr; }
</style></head><body style="position:relative">
<img class="logo" src="${logo}">
<div class="kicker">قیمت روز خودرو — ${day}</div>
<h1>${B.h1}</h1>
${photo ? `<div class="photo ${car.photoStyle}"><img src="${photo}"></div>
<div class="name">${car.name}</div>
${car.maker ? `<div class="maker">${car.maker}</div>` : ''}` : `<div class="photo none"><div class="bigname">${car.name}</div><div class="bigmaker">${car.maker || car.brand || ''}</div></div>`}
<div class="badge">${B.badge}</div>
${car.approx ? `<div class="approx">تقریبی — فقط ${fa(car.n)} آگهی</div>` : ''}
<div class="bars">
  <div class="bar used"><div class="val">${price(B.a.v)}</div><div class="unit">تومان</div><div class="col" style="height:${h(B.a.v)}px"></div></div>
  <div class="bar new"><div class="val">${price(B.b.v)}</div><div class="unit">تومان</div><div class="col" style="height:${h(B.b.v)}px"></div></div>
</div>
<div class="base"></div>
<div class="labels"><div class="lab">${B.a.lab}</div><div class="lab">${B.b.lab}</div></div>
<div class="foot">${B.foot} — قیمت‌ها پیشنهادی است، نه معامله</div>
${car.credit ? `<div class="credit">Photo: ${car.credit.replace(/</g, '')}</div>` : ''}
</body></html>`;
}

if (require.main === module) (async () => {
  const now = new Date();
  const data = await load(now.getTime());
  const out = path.join(ROOT, 'media', 'stories', now.toLocaleDateString('en-CA'));
  fs.mkdirSync(out, { recursive: true });
  const metaFile = path.join(out, 'meta.json');
  const meta = { day: now.toLocaleDateString('en-CA'), dataAt: data.dataAt, source: data.source, stale: data.stale, cars: [], noPhoto: [] };
  // old data: no story (the panel says so); nothing else of today's is touched
  if (data.stale) {
    fs.writeFileSync(metaFile, JSON.stringify(meta));
    console.log(`done: stale data (${data.dataAt ? new Date(data.dataAt).toISOString() : 'none'}), no story built`);
    return;
  }
  // the families shown the last time a story was built (never two days in a row)
  let prev = [];
  try {
    const days = fs.readdirSync(path.join(ROOT, 'media', 'stories')).filter((d) => /^d{4}-d{2}-d{2}$/.test(d) && d < meta.day).sort().reverse();
    for (const d of days) { const m = JSON.parse(fs.readFileSync(path.join(ROOT, 'media', 'stories', d, 'meta.json'), 'utf8')); if (m.cars && m.cars.length) { prev = m.cars.map((c) => c.family); break; } }
  } catch (_) { /* no earlier day */ }
  const demand = await loadDemand();
  const all = candidates({ posts: data.posts, newItems: data.newItems, now: now.getTime(), demand });
  let picked = pickCars(all, { now, photoFor, prev });
  // a picked car with no photo: one is looked for (Wikimedia Commons, by its English name from Divar's
  // catalog) and kept in media/cars; a car that still has none gets a frame with its name
  let looked = false;
  for (const c of picked.cars) {
    if (c.hasPhoto) continue;
    const found = await commonsPhoto(c.label).catch((e) => { console.log(`Commons (${c.label}): ${e.message}`); return null; });
    if (found) { looked = true; console.log(`photo of ${c.label} found on Wikimedia Commons («${found.title}»${found.credit ? `, ${found.credit}` : ''}) — check before posting`); }
    await new Promise((ok) => setTimeout(ok, 3000)); // gently, one after another
  }
  // still none: a photo from one of our own live ads of that model (tools/ad-photo.js), kept for next time
  const { adPhoto } = require('./ad-photo');
  for (const c of picked.cars) {
    if (c.hasPhoto || photoFor(c.modelKey)) continue;
    const got = await adPhoto({ label: c.label, family: c.family, posts: data.posts, now: now.getTime() }).catch((e) => { console.log(`ad photo (${c.label}): ${e.message}`); return null; });
    if (got) { looked = true; console.log(`photo of ${c.label} taken from ad ${got.token}`); }
  }
  if (looked) picked = pickCars(all, { now, photoFor, prev });
  const cars = picked.cars;
  meta.cars = cars.map((c) => ({ name: c.name, family: c.family, kind: c.kind, approx: c.approx, n: c.n, hasPhoto: c.hasPhoto, source: c.photo ? sourceOf(c.photo) : null, file: c.photo ? path.basename(c.photo) : null }));
  meta.noPhoto = picked.noPhoto;
  fs.writeFileSync(metaFile, JSON.stringify(meta));
  if (picked.noPhoto.length) console.log('no photo in media/cars:', picked.noPhoto.map((x) => x.name).join('، '));
  for (const c of cars) console.log(`${c.name} ${c.year} [${c.kind}${c.approx ? ', approx' : ''}]: used ${Math.round(c.used / 1e6)} (n=${c.n})${c.fresh ? ` · new ${Math.round(c.fresh / 1e6)} (${c.freshYear})` : c.other ? ` · vs ${c.other.year}: ${Math.round(c.other.used / 1e6)}` : ' · good buy vs usual'}`);
  const ok = cars;
  if (!ok.length) { console.log('done: no car had enough ads today'); return; }
  const day = now.toLocaleDateString('fa-IR', { day: 'numeric', month: 'long', year: 'numeric' });
  const tmp = path.join(out, 'frames');
  fs.mkdirSync(tmp, { recursive: true });
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  const page = await browser.newPage({ viewport: { width: 1080, height: 1920 } });
  // each car's photo: cut out when its background is a plain studio one, else shown as a card
  for (const car of ok) {
    if (!car.photo) { car.photoFile = ''; car.photoStyle = 'none'; continue; } // no photo: a frame with the name
    const r = await cutPhoto(page, car.photo);
    car.photoFile = r.clean ? r.file : car.photo;
    car.photoStyle = r.clean ? 'cut' : 'card';
    car.credit = creditFor(car.photo); // a CC BY photo: its photographer under the frame
  }
  const list = [];
  const FPS = 30;
  const GROW = 24; // frames of the bars growing
  // each car is 4 s on screen (0.8 s growing + 3.2 s still) = two bars of the music at 120 bpm,
  // so every slide starts on a bar, with the music's «whoosh» and hit (tools/make-music.js)
  const HOLD = 3.2;
  const SLIDE = GROW / FPS + HOLD;
  for (const [i, car] of ok.entries()) {
    for (let f = 0; f <= GROW; f++) {
      const t = f / GROW;
      const ease = 1 - (1 - t) ** 3;
      const file = path.join(tmp, `c${i + 1}-${String(f).padStart(3, '0')}.png`);
      const hf = path.join(tmp, 'frame.html');
      fs.writeFileSync(hf, html(car, ease, day));
      await page.goto(`file:///${hf.replace(/\\/g, '/')}`);
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({ path: file });
      list.push(`file '${file.replace(/\\/g, '/')}'\nduration ${f === GROW ? HOLD : 1 / FPS}`);
      if (f === GROW) fs.copyFileSync(file, path.join(out, `frame-${i + 1}.png`));
    }
  }
  await browser.close();
  list.push(list[list.length - 1].split('\n')[0]); // the concat list repeats the last file once
  const listFile = path.join(tmp, 'list.txt');
  fs.writeFileSync(listFile, list.join('\n'));
  // the same music under every story, cut to the video and faded out at its end
  const music = path.join(ROOT, 'media', 'brand', 'story-music.wav');
  if (!fs.existsSync(music)) execFileSync(process.execPath, [path.join(__dirname, 'make-music.js'), 'news', '--use']);
  const len = ok.length * SLIDE;
  // the folder's own ffmpeg (portable copy) first, else the one installed on Windows
  const ffmpeg = fs.existsSync(path.join(ROOT, 'runtime', 'ffmpeg.exe')) ? path.join(ROOT, 'runtime', 'ffmpeg.exe') : 'ffmpeg';
  execFileSync(ffmpeg, ['-v', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', listFile, '-i', music,
    '-filter_complex', `[1:a]atrim=0:${len},loudnorm=I=-14:TP=-1.5:LRA=11,afade=t=in:d=0.05,afade=t=out:st=${len - 1.2}:d=1.2[a]`,
    '-map', '0:v', '-map', '[a]', '-vf', 'fps=30,format=yuv420p', '-c:v', 'libx264', '-preset', 'medium', '-crf', '20',
    '-c:a', 'aac', '-b:a', '160k', '-t', String(len), '-movflags', '+faststart', path.join(out, 'story.mp4')]);
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(`done: ${out}`);
})().catch((e) => { console.error(e); process.exit(1); });
