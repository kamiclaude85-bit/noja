/*
 * Divar's car catalog: make → model → trim, with the real value Divar takes in a search and, where
 * Divar shows one, the photo of its category card. Used by tools/divar-cars.js (by hand) and by the
 * bot's weekly refresh (catalogrefresh.js).
 *
 * The tree comes from Divar's own JSON (what its filter «برند و تیپ» loads):
 *   1. static/public/search/filters-config.json — the value of every entry («peugeot/206/3p»),
 *      keyed by Divar's English name;
 *   2. POST v8/postlist/w/filters — the car filter's address of its lazy list (category + version);
 *   3. POST v8/w/lazy-multi-select-hierarchy-options — the whole tree with the Persian names.
 * The photos come from the category cards on Divar's search pages (their state holds each card's
 * image beside the same English name). Only the address is kept; no image is downloaded.
 *
 * Shape: { builtAt, source, category, imgBase, trims: { modelName: [[slug, fa]] }, imgTried: { page: day },
 *   brands: [{ slug, key, fa, img?, models: [{ slug, path, key, fa, img?, trims: [...] }] }] }
 *   path = the value in Divar's address: /s/<city>/car/<path>; slug = its last part; img is after imgBase.
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const P = require('./parser');

const CONFIG = 'https://s100.divarcdn.com/static/public/search/filters-config.json?version=1.0';
const IMG_BASE = 'https://s100.divarcdn.com/static/images/navigation-products/webp_card/';
const RETRY_PAGE_DAYS = 45; // a page that gave no new photo is not opened again sooner
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pause = () => sleep(2500 + Math.random() * 2000); // slow, like a person

// words that name a trim, a gearbox, a fuel or an engine, not a model
const TRIM_LATIN = /^(g|gl|gx|gxl|gxr|gxh|gli|glx|gs|s|sx|se|ex|e|el|elx|l|lx|r|rs|sd|cvt|at|mt|plus|tu3|tu5|tu5p|xu7|xu7p|ef7|ef7p|v\d+|\d+\.\d+|turbo|hybrid|cng)$/i;
const TRIM_FA = /^(اتوماتیک|اتومات|دنده|ای|دستی|پلاس|معمولی|بنزینی|دوگانه|سوز|توربو|لیتر|پانوراما|تیپ|ساده|آپشنال|فول|اسپرت)$/;

/**
 * The model a Divar entry is, in the name the program uses for an ad's model (src/car-models.js):
 * the trim words are peeled off the end — «سمند LX» → «سمند», «شاهین G CVT» → «شاهین»,
 * «سایپا اطلس E Plus اتوماتیک» → «سایپا اطلس» — while «سمند سورن» and «پراید 131» stay models.
 */
function modelName(fa) {
  // «2 لیتر» / «1.5 لیتر»: the engine size goes with its number
  const words = P.normalizeText(fa).replace(/٫/g, '.').replace(/\d+(\.\d+)?\s*لیتر/g, ' ').split(' ').filter(Boolean);
  while (words.length > 1 && (TRIM_LATIN.test(words[words.length - 1]) || TRIM_FA.test(words[words.length - 1]))) words.pop();
  return words.join(' ');
}

/**
 * The trims of each model, as the panel groups an ad's trim (public/pages.js trimGroupOf):
 * { modelName: [[slug, fa], …] } — Divar's own trim list of the model; for a make whose second level
 * is itself trims («دنا پلاس»، «شاهین G») the make's name holds them; [] when Divar lists none.
 */
function trimsByModel(brands) {
  const out = {};
  for (const b of brands) {
    for (const m of b.models) {
      const name = modelName(m.fa);
      if (name !== P.normalizeText(m.fa)) {
        // a variant of a model: «دنا پلاس» is the trim «پلاس» of «دنا»
        (out[name] = out[name] || []).push([m.slug, P.normalizeText(m.fa).slice(name.length).trim() || m.fa]);
      } else if (!out[name]) {
        out[name] = m.trims.map((t) => [t.slug, t.fa.startsWith(m.fa) ? t.fa.slice(m.fa.length).trim() || t.fa : t.fa]);
      }
    }
  }
  return out;
}

/** The tree of the filter → brands with models and trims (pure: tested by running it on the saved answers). */
function buildTree(options, values) {
  const node = (n, depth, up) => {
    const k = n.data.key;
    // Divar's table of addresses lags behind its filter: a new entry has none yet. Its own name in
    // «?brand_model=» is taken by Divar's search page, so that is its address until the table has it.
    const p = values[k] != null ? values[k] : `?brand_model=${encodeURIComponent(k)}`;
    const own = (up && k.startsWith(`${up} `) ? k.slice(up.length + 1) : k).toLowerCase().replace(/[^a-z0-9.]+/g, '-').replace(/^-|-$/g, '');
    const o = { slug: values[k] != null ? p.split('/').pop() : own, path: p, key: k, fa: n.data.title };
    const kids = (n.children || []).map((c) => node(c, depth + 1, k));
    if (depth === 0) o.models = kids; else o.trims = kids;
    return o;
  };
  const brands = (options.children || []).map((b) => {
    const o = node(b, 0);
    o.models = (o.models || []).map((m) => ({ ...m, models: undefined }));
    return o;
  });
  // brands have models; models have trims (and trims may have trims): rename one level
  for (const b of brands) b.models = b.models.map((m) => { const { models, ...r } = m; return { ...r, trims: m.trims || [] }; });
  return brands;
}

/** Every entry of the tree (makes, models, trims), each with its depth-first place. */
function entries(brands) {
  const out = [];
  const walk = (list) => { for (const x of list || []) { out.push(x); walk(x.trims); } };
  for (const b of brands || []) { out.push(b); walk(b.models); }
  return out;
}

/** The cards of a Divar page's source: [[English name, image address after IMG_BASE]]. */
function cardsOf(html) {
  const text = String(html || '').replace(/\\u002F/gi, '/');
  const out = [];
  for (const card of text.split('{"image":{"url_light":"').slice(1)) {
    const url = card.slice(0, card.indexOf('"'));
    const key = /"brand_model":\{"repeated_string":\{"value":\["([^"]+)"\]/.exec(card.slice(0, 1200));
    if (key && url.startsWith(IMG_BASE)) out.push([key[1], url.slice(IMG_BASE.length)]);
  }
  return out;
}

/**
 * What is already known, carried over to a newly read tree (by Divar's English name): the photos, and
 * the address of an entry Divar's table has since dropped.
 */
function carryOver(brands, old) {
  const have = new Map(entries(old && old.brands).map((x) => [x.key, x]));
  for (const x of entries(brands)) {
    const o = have.get(x.key);
    if (!o) continue;
    if (!x.img && o.img) x.img = o.img;
    const was = o.path || o.slug;
    if (String(x.path).startsWith('?') && was && !String(was).startsWith('?')) { x.path = was; x.slug = o.slug; }
  }
}

/**
 * Open the search pages of the makes and models that still miss a photo and take what their cards
 * show. `limit`: pages this time. `onSave`: called every 20 pages so a stopped run keeps its work.
 */
async function collectImages(page, data, { limit = Infinity, log = () => {}, onSave = null, day = Math.floor(Date.now() / 864e5) } = {}) {
  const byKey = new Map(entries(data.brands).map((x) => [x.key, x]));
  const tried = (data.imgTried = data.imgTried || {});
  const under = (list) => (list || []).flatMap((x) => [x, ...under(x.trims)]);
  // the front page (the makes), each make's page, then each model that has trims
  const pages = [['', data.brands]];
  for (const b of data.brands) if (!b.path.startsWith('?')) pages.push([b.path, under(b.models)]);
  for (const b of data.brands) for (const m of b.models) if (m.trims.length && !m.path.startsWith('?')) pages.push([m.path, under(m.trims)]);
  // the fullest first: a run that is cut short still covers the cars people ask for
  pages.splice(1, pages.length, ...pages.slice(1).sort((a, b) => b[1].length - a[1].length));
  let opened = 0; let fails = 0; let found = 0;
  for (const [at, kids] of pages) {
    if (opened >= limit) break;
    if (!kids.some((k) => !k.img) || (tried[at] && day - tried[at] < RETRY_PAGE_DAYS)) continue;
    opened++;
    try {
      await page.goto(`https://divar.ir/s/tehran/car${at ? `/${at}` : ''}`, { waitUntil: 'domcontentloaded', timeout: 45000 });
      // the page first comes as an empty frame and fills itself
      await page.waitForFunction(() => document.documentElement.innerHTML.length > 100000, null, { timeout: 20000 });
      for (const [key, img] of cardsOf(await page.content())) {
        const e = byKey.get(key);
        if (e && !e.img) { e.img = img; found++; }
      }
      tried[at] = day;
      fails = 0;
    } catch (e) {
      log(`photos: ${at || 'car'}: ${String(e.message || e).split('\n')[0]}`);
      if (++fails >= 5) { log('photos: five pages in a row failed; the rest is left for next time'); break; }
    }
    if (opened % 20 === 0) { log(`photos: ${opened} pages, ${found} new`); if (onSave) onSave(); }
    await pause();
  }
  return { opened, found };
}

/** Read the whole tree from Divar (three slow requests) through a Playwright page. */
async function fetchTree(page, log = () => {}) {
  await page.goto('https://divar.ir/s/tehran/car', { waitUntil: 'domcontentloaded', timeout: 45000 });
  await pause();
  const get = (url, init) => page.evaluate(async ([u, i]) => {
    // the static file on Divar's CDN is read without cookies (it allows no credentials); the API with the session
    const r = await fetch(u, i ? { ...i, credentials: 'include' } : {});
    if (!r.ok) throw new Error(`${u}: HTTP ${r.status}`);
    return r.json();
  }, [url, init]);
  const post = (url, body) => get(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

  const config = await get(CONFIG);
  const category = Object.entries(config.category_values_to_slugs).find(([, slug]) => slug === 'car')[0]; // «light»
  const values = config.path_filters_values_per_category[category].brand_model;
  log(`filters-config: category «${category}», ${Object.keys(values).length} values`);
  await pause();

  const filters = await post('https://api.divar.ir/v8/postlist/w/filters', { city_ids: ['1'], data: { form_data: { data: { category: { str: { value: category } } } } } });
  let lazy = null;
  const find = (o) => { if (!o || typeof o !== 'object' || lazy) return; if (o.lazy_payload && o.lazy_payload.filter_name === 'brand_model') { lazy = o.lazy_payload; return; } for (const v of Object.values(o)) find(v); };
  find(filters);
  if (!lazy) throw new Error('the car filter has no lazy list of brands (Divar changed its filter?)');
  log(`lazy list: ${lazy.category}/${lazy.filter_name} version ${lazy.version}`);
  await pause();

  const tree = await post('https://api.divar.ir/v8/w/lazy-multi-select-hierarchy-options', { payload: lazy });
  const brands = buildTree(tree.options, values);
  return { builtAt: Date.now(), source: 'divar filters-config.json + lazy-multi-select-hierarchy-options', category, imgBase: IMG_BASE, brands, trims: trimsByModel(brands) };
}

const readCatalog = (file) => { try { const j = JSON.parse(fs.readFileSync(file, 'utf8')); return j && Array.isArray(j.brands) ? j : null; } catch (_) { return null; } };

/** Is `next` fit to replace `old`? Never an empty one, never one much smaller (a half-read answer). */
function acceptable(next, old) {
  if (!next || !Array.isArray(next.brands)) return false;
  const size = (c) => ({ makes: c.brands.length, all: entries(c.brands).length });
  const n = size(next);
  if (n.makes < 50 || n.all < 1000) return false;
  if (!old || !Array.isArray(old.brands)) return true;
  const o = size(old);
  return n.makes >= o.makes * 0.95 && n.all >= o.all * 0.95;
}

/** Written beside first, then renamed: a stopped write leaves the good file as it was. */
function writeCatalog(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(data));
  fs.renameSync(`${file}.tmp`, file);
}

module.exports = { buildTree, modelName, trimsByModel, entries, cardsOf, carryOver, collectImages, fetchTree, readCatalog, acceptable, writeCatalog, IMG_BASE };
