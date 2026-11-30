#!/usr/bin/env node
/*
 * Divar's car catalog: make → model → trim, with the real value Divar takes in a search.
 *
 * Read from Divar's own JSON (what its filter «برند و تیپ» loads), not from the page:
 *   1. static/public/search/filters-config.json — the value of every entry («peugeot/206/3p»),
 *      keyed by Divar's English name;
 *   2. POST v8/postlist/w/filters — the car filter's address of its lazy list (category + version);
 *   3. POST v8/w/lazy-multi-select-hierarchy-options — the whole tree with the Persian names.
 * Three requests in all, a few seconds apart, from a Chrome page that is open on Divar (the same
 * Chrome the bot uses). Output, the same file twice:
 *   data/divar-cars.json     the data file
 *   public/divar-cars.json   the copy the panels and the bot's updates carry
 *
 *   node tools/divar-cars.js              a clean Chrome window (works while the bot runs)
 *   node tools/divar-cars.js --profile    the bot's own Chrome profile (its Divar session); the bot must be stopped
 *
 * Shape: { builtAt, source, category, trims: { modelName: [[slug, fa]] }, brands: [{ slug, key, fa, models: [{ slug, path, key, fa, trims: [{ slug, path, key, fa, trims: [...] }] }] }] }
 *   path = the value in Divar's address: /s/<city>/car/<path>; slug = its last part.
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const P = require('../src/parser');

const ROOT = path.join(__dirname, '..');
const OUTS = [path.join(ROOT, 'data', 'divar-cars.json'), path.join(ROOT, 'public', 'divar-cars.json')];
const CONFIG = 'https://s100.divarcdn.com/static/public/search/filters-config.json?version=1.0';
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
  const words = P.normalizeText(fa).replace(/\d+(\.\d+)?\s*لیتر/g, ' ').split(' ').filter(Boolean);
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
  const node = (n, depth) => {
    const k = n.data.key;
    const p = values[k];
    if (p == null) throw new Error(`no value for «${k}» (${n.data.title})`);
    const o = { slug: p.split('/').pop(), path: p, key: k, fa: n.data.title };
    const kids = (n.children || []).map((c) => node(c, depth + 1));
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

async function main() {
  const { chromium } = require('playwright-core');
  let browser = null;
  let ctx;
  if (process.argv.includes('--profile')) {
    ctx = await chromium.launchPersistentContext(path.join(ROOT, 'chrome-profile'), { channel: 'chrome', headless: true, locale: 'fa-IR' });
  } else {
    browser = await chromium.launch({ channel: 'chrome', headless: true });
    ctx = await browser.newContext({ locale: 'fa-IR' });
  }
  try {
    const page = ctx.pages()[0] || (await ctx.newPage());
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
    console.log(`filters-config: category «${category}», ${Object.keys(values).length} values`);
    await pause();

    const filters = await post('https://api.divar.ir/v8/postlist/w/filters', { city_ids: ['1'], data: { form_data: { data: { category: { str: { value: category } } } } } });
    let lazy = null;
    const find = (o) => { if (!o || typeof o !== 'object' || lazy) return; if (o.lazy_payload && o.lazy_payload.filter_name === 'brand_model') { lazy = o.lazy_payload; return; } for (const v of Object.values(o)) find(v); };
    find(filters);
    if (!lazy) throw new Error('the car filter has no lazy list of brands (Divar changed its filter?)');
    console.log(`lazy list: ${lazy.category}/${lazy.filter_name} version ${lazy.version}`);
    await pause();

    const tree = await post('https://api.divar.ir/v8/w/lazy-multi-select-hierarchy-options', { payload: lazy });
    const brands = buildTree(tree.options, values);
    const out = { builtAt: Date.now(), source: 'divar filters-config.json + lazy-multi-select-hierarchy-options', category, brands, trims: trimsByModel(brands) };
    for (const f of OUTS) { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(out)); }
    let models = 0; let trims = 0;
    const count = (list) => { for (const t of list) { trims++; count(t.trims || []); } };
    for (const b of brands) { models += b.models.length; for (const m of b.models) count(m.trims); }
    console.log(`done: ${brands.length} makes, ${models} models, ${trims} trims → ${OUTS.map((f) => path.relative(ROOT, f)).join(' and ')}`);
  } finally {
    if (browser) await browser.close(); else await ctx.close();
  }
}

if (require.main === module) main().then(() => process.exit(0)).catch((e) => { console.error(e.message || e); process.exit(1); });
module.exports = { buildTree, modelName, trimsByModel };
