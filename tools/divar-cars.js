#!/usr/bin/env node
/*
 * Rebuild Divar's car catalog (src/catalog.js says what is read and how) into public/divar-cars.json,
 * the copy the panels and the bot's updates carry.
 *
 *   node tools/divar-cars.js               a clean Chrome window (works while the bot runs)
 *   node tools/divar-cars.js --profile     the bot's own Chrome profile (its Divar session); the bot must be stopped
 *   node tools/divar-cars.js --pages=100   open at most that many search pages for photos (0: none)
 */
'use strict';

const path = require('node:path');

const C = require('../src/catalog');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, 'public', 'divar-cars.json');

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
    const old = C.readCatalog(OUT);
    const data = await C.fetchTree(page, console.log);
    if (!C.acceptable(data, old)) throw new Error('the new catalog is empty or much smaller than the one here; nothing written');
    C.carryOver(data.brands, old);
    data.trims = C.trimsByModel(data.brands);
    data.imgTried = (old && old.imgTried) || {};
    const save = () => C.writeCatalog(OUT, data);
    save();
    const arg = process.argv.find((a) => a.startsWith('--pages='));
    await C.collectImages(page, data, { limit: arg ? Number(arg.slice(8)) : Infinity, log: console.log, onSave: save });
    save();
    const all = C.entries(data.brands);
    console.log(`done: ${data.brands.length} makes, ${all.length} entries, ${all.filter((x) => x.img).length} with a photo → ${path.relative(ROOT, OUT)}`);
  } finally {
    if (browser) await browser.close(); else await ctx.close();
  }
}

if (require.main === module) main().then(() => process.exit(0)).catch((e) => { console.error(e.message || e); process.exit(1); });
module.exports = { buildTree: C.buildTree, modelName: C.modelName, trimsByModel: C.trimsByModel };
