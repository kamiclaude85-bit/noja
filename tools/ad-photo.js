/*
 * A photo for a story car that has none in media/cars (and none on Wikimedia): one taken from our own
 * live ads of the same model — a personal seller's first, then any — the ad's cover photo (the front or
 * three-quarter view in nearly every ad). One download at a time, a few seconds apart, like the bot.
 * The photo is kept as media/cars/<model>.jpg (so it is not downloaded again), with the label
 * «عکس از آگهی کاربر» in media/cars/credits.json and its ad in media/cars/ad-photos.json.
 *
 * What it checks: a landscape photo of 900 px or more, neither dark nor washed out. It cannot see a
 * readable plate or a person: a photo that turns out to have one is put in media/cars/rejected.json
 * (by the ad's token, `node tools/ad-photo.js --reject <token>`), and the next ad's photo is taken.
 * To use your own photo instead, put a file with the same name in media/cars: the page then says so.
 *
 *   node tools/ad-photo.js --missing       one photo for every sure model that has none
 *   node tools/ad-photo.js "<model label>" for one model
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const P = require('../src/parser');
const D = require('../src/deals');
const SP = require('../src/storypick');
const { AD_LABEL, setCredit } = require('./commons-photo');

const ROOT = path.join(__dirname, '..');
const CARS_DIR = path.join(ROOT, 'media', 'cars');
const ADS_FILE = path.join(CARS_DIR, 'ad-photos.json');
const REJECTED_FILE = path.join(CARS_DIR, 'rejected.json');
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
const MIN_WIDTH = 900;
const MAX_TRIES = 12; // photos tried for one model
const GAP_MS = [3000, 6000]; // a few seconds between two downloads

const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (_) { return d; } };
const fileNameOf = (label) => `${String(label).replace(/[\\/:*?"<>|]/g, ' ').replace(/\s+/g, ' ').trim()}.jpg`;

/**
 * The ads to take a photo from, best first: live ads of the model family with a photo, personal sellers
 * first, then the others (newest seen first in each); rejected ads left out.
 */
function adsFor(posts, family, { now = Date.now(), rejected = [] } = {}) {
  const bad = new Set(rejected);
  const ok = posts.filter((p) => p && !p.removed && Array.isArray(p.images) && p.images.length && !bad.has(p.token)
    && SP.familyOf(P.modelOf(p).key) === family && D.lifeOf(p, now).status !== 'archived');
  const seen = (p) => Number(p.lastSeenAt) || Number(p.lastReadAt) || 0;
  const rank = (p) => (p.seller === 'personal' ? 0 : 1);
  return ok.sort((a, b) => rank(a) - rank(b) || seen(b) - seen(a));
}

/**
 * Tries the photos of those ads one by one until `tryImage(url, ad)` takes one ({ ok, reason }).
 * A photo that is refused (small, dark, a failed download…) only moves on to the next.
 * Returns { ad, url } or null.
 */
async function pickAdPhoto(ads, tryImage, { sleep = () => Promise.resolve(), max = MAX_TRIES, log = () => {} } = {}) {
  let tries = 0;
  for (const ad of ads) {
    for (const url of ad.images.slice(0, 1)) { // the cover only (the next ones are mostly the inside)
      if (tries >= max) return null;
      if (tries) await sleep();
      tries++;
      let r;
      try { r = await tryImage(url, ad); } catch (e) { r = { ok: false, reason: e.message }; }
      if (r && r.ok) return { ad, url };
      log(`  skipped ${ad.token}: ${(r && r.reason) || 'not usable'}`);
      if (r && r.skipAd) break;
    }
  }
  return null;
}

// ---------- the real download ----------
const ffmpegExe = () => (fs.existsSync(path.join(ROOT, 'runtime', 'ffmpeg.exe')) ? path.join(ROOT, 'runtime', 'ffmpeg.exe') : 'ffmpeg');

/** Width and height of a JPEG, or null. */
function jpegSize(buf) {
  let i = 2;
  while (i + 9 < buf.length) {
    if (buf[i] !== 0xff) { i++; continue; }
    const m = buf[i + 1];
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { h: buf.readUInt16BE(i + 5), w: buf.readUInt16BE(i + 7) };
    i += 2 + buf.readUInt16BE(i + 2);
  }
  return null;
}

/** Average brightness (0–255) of an image file, from a 16×16 grey copy. */
function brightness(file) {
  const raw = execFileSync(ffmpegExe(), ['-v', 'error', '-i', file, '-vf', 'scale=16:16', '-pix_fmt', 'gray', '-f', 'rawvideo', '-'], { maxBuffer: 1 << 20 });
  return raw.reduce((s, v) => s + v, 0) / (raw.length || 1);
}

/** Downloads one ad photo into `dest` (as a JPEG) and checks it. { ok, reason }. */
async function fetchAdPhoto(url, dest) {
  const r = await fetch(url, { headers: { 'user-agent': UA, referer: 'https://divar.ir/', accept: 'image/webp,image/*' }, signal: AbortSignal.timeout(60000) });
  if (!r.ok) return { ok: false, reason: `download ${r.status}` };
  const tmp = `${dest}.src`;
  fs.writeFileSync(tmp, Buffer.from(await r.arrayBuffer()));
  try {
    execFileSync(ffmpegExe(), ['-v', 'error', '-y', '-i', tmp, '-q:v', '2', '-f', 'mjpeg', dest]);
  } catch (_) { return { ok: false, reason: 'not a picture' }; } finally { fs.rmSync(tmp, { force: true }); }
  const size = jpegSize(fs.readFileSync(dest));
  if (!size || size.w < MIN_WIDTH) return { ok: false, reason: `small (${size ? size.w : '?'} px)` };
  if (size.w / size.h < 1.2) return { ok: false, reason: 'not a landscape photo' };
  const b = brightness(dest);
  if (b < 70 || b > 215) return { ok: false, reason: `too ${b < 70 ? 'dark' : 'bright'} (${Math.round(b)})` };
  return { ok: true };
}

/**
 * The photo for one model from the live ads: saved as media/cars/<label>.jpg. Returns { file, token, url } or null.
 * `posts`: market posts (deals.marketPost) with their `images`.
 */
async function adPhoto({ label, family, posts, now = Date.now(), log = console.log }) {
  const ads = adsFor(posts, family, { now, rejected: readJson(REJECTED_FILE, []) });
  if (!ads.length) return null;
  fs.mkdirSync(CARS_DIR, { recursive: true });
  const name = fileNameOf(label);
  const file = path.join(CARS_DIR, name);
  const tmp = path.join(CARS_DIR, `.try-${process.pid}.jpg`);
  const got = await pickAdPhoto(ads, async (url) => {
    const r = await fetchAdPhoto(url, tmp);
    return r;
  }, { sleep: () => new Promise((ok) => setTimeout(ok, GAP_MS[0] + Math.random() * (GAP_MS[1] - GAP_MS[0]))), log });
  if (!got) { fs.rmSync(tmp, { force: true }); return null; }
  fs.renameSync(tmp, file);
  setCredit(name, AD_LABEL);
  const all = readJson(ADS_FILE, {});
  all[name] = { token: got.ad.token, url: got.ad.url, image: got.url, size: fs.statSync(file).size, at: Date.now() };
  fs.writeFileSync(ADS_FILE, JSON.stringify(all, null, 2));
  fs.appendFileSync(path.join(CARS_DIR, 'sources.txt'), `${name} — ${AD_LABEL} (${got.ad.url})\n`);
  return { file, token: got.ad.token, url: got.ad.url };
}

/** Marks an ad's photo as bad (a readable plate, a person…): never taken again, and its model's photo is removed. */
function reject(token) {
  const list = readJson(REJECTED_FILE, []);
  if (!list.includes(token)) list.push(token);
  fs.writeFileSync(REJECTED_FILE, JSON.stringify(list, null, 2));
  const all = readJson(ADS_FILE, {});
  for (const [name, v] of Object.entries(all)) {
    if (v.token === token) { fs.rmSync(path.join(CARS_DIR, name), { force: true }); delete all[name]; setCredit(name, ''); }
  }
  fs.writeFileSync(ADS_FILE, JSON.stringify(all, null, 2));
}

module.exports = { adPhoto, adsFor, pickAdPhoto, reject, fileNameOf, jpegSize, MIN_WIDTH };

if (require.main === module) (async () => {
  const arg = process.argv[2];
  if (arg === '--reject') { reject(process.argv[3]); console.log('rejected', process.argv[3]); return; }
  const { load } = require('./make-story');
  const data = await load();
  const all = SP.candidates({ posts: data.posts, newItems: data.newItems });
  const { photoFor } = require('./make-story');
  const want = arg === '--missing' ? all.filter((c) => !c.approx && !photoFor(c.modelKey)) : all.filter((c) => c.label === arg || c.name === arg);
  for (const c of want) {
    const r = await adPhoto({ label: c.label, family: c.family, posts: data.posts });
    console.log(`${c.label}: ${r ? `${path.basename(r.file)} from ad ${r.token}` : 'no usable photo'}`);
  }
})().catch((e) => { console.error(e); process.exit(1); });
