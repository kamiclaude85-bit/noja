/*
 * Instagram story: «today's price of a new car vs a used one», from the bot's own ads (used: the
 * usual market price of the trim and year) and Bama's daily new-car list (market price of the
 * newest year, same gearbox and engine).
 * Which cars: the most advertised ones (their prices are the surest and their market the liveliest),
 * a different few each day — the top 12 take turns, 5 a day, so two days in a row do not repeat.
 *
 * Output (media/stories/<day>/): frame-1.png … one 1080×1920 image per car, and story.mp4 where
 * each car's bars grow and then hold (about 3.5 s a car).
 * Photos: the makers' own product photos in media/makers/<car>/.
 *
 *   node tools/make-story.js            (reads data/ads.json; read-only)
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
const { commonsPhoto, creditFor } = require('./commons-photo');

const ROOT = path.join(__dirname, '..');
const DATA = path.join(ROOT, 'data');

// ---------- which cars today ----------
// (until Nov 2026 the story had a fixed list of six cars; now it picks them from the ads)
const POOL = 12; // the most advertised cars that take turns
const PER_DAY = 5;
const MIN_ADS = 8; // fewer ads of a model, trim and year: its usual price is not sure enough to post

// The maker under the name. Divar's catalog files Iran Khodro and Saipa cars under the model
// («دنا», «شاهین»), so these two go by the model's first word; others by the catalog's brand.
const IKCO = /^(دنا|پژو|سمند|رانا|سورن|تارا|ری|هایما)$/;
const SAIPA = /^(شاهین|ساینا|کوییک|سایپا|پراید|تیبا|اطلس|سهند|زامیاد)$/;
let CATALOG = null;
function makerOf(modelKey) {
  const first = modelKey.split(' ')[0];
  if (IKCO.test(first)) return 'ایران‌خودرو';
  if (SAIPA.test(first)) return first === 'زامیاد' ? 'زامیاد' : 'سایپا';
  if (!CATALOG) { try { CATALOG = JSON.parse(fs.readFileSync(path.join(ROOT, 'public', 'divar-models.json'), 'utf8')); } catch (_) { CATALOG = { brands: [] }; } }
  for (const b of CATALOG.brands || []) {
    for (const m of b.models || []) {
      const k = P.normalizeText(m.fa);
      if (k === modelKey || modelKey.startsWith(`${k} `) || k.startsWith(`${modelKey} `)) return P.normalizeText(b.fa) === first ? '' : b.fa;
    }
  }
  return '';
}

/** A short name for the frame: the model and its trim, without the engine size and filler words. */
function frameName(label, trim) {
  const words = String(trim || '').split(/\s+/).filter((w) => w && !/^\d+(\.\d+)?$|^لیتر$|^بنزینی$/.test(w));
  let name = label;
  for (const w of words) { if (`${name} ${w}`.length > 30) break; name += ` ${w}`; }
  return name;
}

/**
 * Every car the story may show: each model + trim + year with MIN_ADS+ ads (with today's new price
 * when Bama has it), one per model family (its most advertised trim and year).
 * A car no longer made (no new price) is compared with another model year of the same trim
 * (`other`), so every frame has its two bars.
 */
function candidates({ posts, newItems }) {
  const byToken = new Map(posts.map((p) => [p.token, p]));
  const best = new Map();
  const guide = D.priceGuide(posts);
  for (const g of guide) {
    if (!g.enough || g.n < MIN_ADS) continue;
    const ref = byToken.get(g.tokens[0]);
    if (!ref) continue;
    // today's new price of the same kind, when Bama lists one (not for cars no longer made)
    let nc = D.newCarFor(ref, newItems);
    if (nc && !(g.market < nc.max)) nc = null;
    // one car of a family a day: «هیوندای سوناتا» and «هیوندای سوناتا YF» are the same car to a viewer
    const family = g.modelKey.split(' ').slice(0, 2).join(' ');
    const old = best.get(family);
    if (old && old.n >= g.n) continue;
    const m = P.modelOf(ref);
    const year = P.shamsiYear(g.year) || g.year;
    // no new price: the nearest other model year of the same trim with enough ads (else none)
    let other = null;
    if (!nc) {
      const trimOf = g.key.split('|').slice(0, -1).join('|');
      for (const o of guide) {
        if (o === g || !o.enough || o.key.split('|').slice(0, -1).join('|') !== trimOf) continue;
        const oy = P.shamsiYear(o.year) || o.year;
        if (oy === year) continue;
        if (!other || Math.abs(oy - year) < Math.abs(other.year - year) || (Math.abs(oy - year) === Math.abs(other.year - year) && o.n > other.n)) other = { year: oy, used: o.market, n: o.n };
      }
    }
    best.set(family, {
      modelKey: g.modelKey, label: m.label, name: frameName(m.label, m.trim), maker: makerOf(g.modelKey), brand: ref.brand, gearbox: ref.gearbox, year,
      used: g.market, n: g.n, buyGood: g.buyGood, medKm: g.medKm, other,
      ...(nc ? { fresh: nc.max, freshYear: nc.year, off: Math.round((1 - g.market / nc.max) * 100) } : {}),
    });
  }
  return Array.from(best.values());
}

/**
 * Today's cars: of the candidates with a photo in media/cars (the missing ones are looked for
 * first, see the main part), the POOL most advertised, PER_DAY a day in turn.
 */
function pickCars(data, now = new Date()) {
  const all = candidates(data);
  for (const c of all) { c.photo = photoFor(c.modelKey); c.hasPhoto = !!c.photo; }
  const noPhoto = all.filter((c) => !c.hasPhoto).map((c) => c.name);
  if (noPhoto.length && require.main === module) console.log('left out, no photo found:', noPhoto.join('، '));
  const pool = all.filter((c) => c.hasPhoto).sort((a, b) => b.n - a.n).slice(0, POOL);
  if (pool.length <= PER_DAY) return pool;
  // today's turn starts where yesterday's ended
  const dayNo = Math.floor((now.getTime() - now.getTimezoneOffset() * 60000) / 864e5);
  const start = (dayNo * PER_DAY) % pool.length;
  return Array.from({ length: PER_DAY }, (_, i) => pool[(start + i) % pool.length]);
}

// ---------- photos: media/cars/<model name>.jpg|png — the makers' own photos ----------
const CARS_DIR = path.join(ROOT, 'media', 'cars');
/** The photo of a model: the file named as the model (or as the longest start of its name). */
function photoFor(modelKey) {
  let best = null;
  for (const f of fs.existsSync(CARS_DIR) ? fs.readdirSync(CARS_DIR) : []) {
    if (/\.cut\.png$/.test(f) || !/\.(jpe?g|png|webp|img)$/i.test(f)) continue;
    const k = P.normalizeText(f.replace(/\.[^.]+$/, ''));
    if ((modelKey === k || modelKey.startsWith(`${k} `)) && (!best || k.length > best.k.length)) best = { k, file: path.join(CARS_DIR, f) };
  }
  return best && best.file;
}

const fa = (n) => Number(n).toLocaleString('fa-IR');
const faYear = (y) => Number(y).toLocaleString('fa-IR', { useGrouping: false });
const price = (n) => (n >= 1e9 ? `${(n / 1e9).toLocaleString('fa-IR', { maximumFractionDigits: 2 })} میلیارد` : `${fa(Math.round(n / 1e6))} میلیون`);

function load() {
  const j = JSON.parse(fs.readFileSync(path.join(DATA, 'ads.json'), 'utf8'));
  const posts = Object.values(j.ads).filter((r) => r.post).map((r) => ({ ...r.post, removed: r.removed }));
  // Bama's new-car list: today's if read in full, else the latest full one in the backups
  let bp = j.searches.__bama_prices && j.searches.__bama_prices.criteria.bamaPrices;
  if (!bp || bp.partial || bp.items.length < 400) {
    const dir = path.join(DATA, 'backups');
    for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.json.gz')).sort().reverse()) {
      const b = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(dir, f))));
      const s = (b.searches || (b.db && b.db.searches) || {}).__bama_prices;
      const it = s && s.criteria && s.criteria.bamaPrices;
      if (it && it.items.length >= 400) { bp = it; break; }
    }
  }
  return { posts, newItems: bp ? bp.items : [], newAt: bp ? bp.at : null };
}

module.exports = { pickCars, candidates };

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
.photo.none { height: 100px; }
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
<div class="photo ${car.photoStyle}"><img src="${photo}"></div>
<div class="name">${car.name}</div>
${car.maker ? `<div class="maker">${car.maker}</div>` : ''}
<div class="badge">${B.badge}</div>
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
  const data = load();
  // a car with no photo yet: one is looked for (Wikimedia Commons) and kept in media/cars, so no
  // frame is ever without a photo; one that still has none is left out of the turn
  for (const c of candidates(data)) {
    if (photoFor(c.modelKey)) continue;
    const found = await commonsPhoto(c.label).catch((e) => { console.log(`Commons (${c.label}): ${e.message}`); return null; });
    if (found) console.log(`photo of ${c.label} found on Wikimedia Commons («${found.title}»${found.credit ? `, ${found.credit}` : ''}) — check before posting`);
    await new Promise((ok) => setTimeout(ok, 3000)); // gently, one after another
  }
  const cars = pickCars(data);
  for (const c of cars) console.log(`${c.name} ${c.year}: used ${Math.round(c.used / 1e6)} (n=${c.n})${c.fresh ? ` · new ${Math.round(c.fresh / 1e6)} (${c.freshYear})` : c.other ? ` · vs ${c.other.year}: ${Math.round(c.other.used / 1e6)}` : ' · good buy vs usual'}`);
  const ok = cars.filter((c) => !c.missing);
  if (!ok.length) { console.log('done: no car had enough ads today'); return; }
  const now = new Date();
  const day = now.toLocaleDateString('fa-IR', { day: 'numeric', month: 'long', year: 'numeric' });
  const out = path.join(ROOT, 'media', 'stories', now.toLocaleDateString('en-CA'));
  const tmp = path.join(out, 'frames');
  fs.mkdirSync(tmp, { recursive: true });
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  const page = await browser.newPage({ viewport: { width: 1080, height: 1920 } });
  // each car's photo: cut out when its background is a plain studio one, else shown as a card
  for (const car of ok) {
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
