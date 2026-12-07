/* The client side of the permissions (public/access.js, the menu, the dashboard cards): nothing refers to a permission that does not exist, every page has a rule, and the home page follows the permissions. */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const catalog = new Set([...read('host/lib/perm.php').split('function perm_default_roles')[0].matchAll(/^\s+'([a-z_]+\.[a-z_]+)'\s*=>\s*\[/gm)].map((m) => m[1]));

function load(perms) {
  const ctx = { App: { perms }, $$: () => [], $: () => null, h: () => ({}), pageHead: () => ({}), console };
  vm.createContext(ctx);
  vm.runInContext(`${read('public/access.js')}\nthis.api = { can, canAny, canAds, pageAllowed, homeRoute, PAGE_PERMS };`, ctx);
  ctx.App.perms = perms; // (access.js starts with none: the PC panel has no users)
  return ctx.api;
}

test('the catalog is read', () => { assert.ok(catalog.size >= 25 && catalog.has('leads.own_only') && catalog.has('backup.manage')); });

test('every permission the pages, the menu and the cards mention exists', () => {
  const used = new Set();
  for (const f of ['public/access.js', 'public/dash-cards.js', 'public/index.html']) {
    for (const m of read(f).matchAll(/\b((?:dash|leads|market|deals|commission|reports|sms|users|settings|backup|activity|errors)\.[a-z_]+)\b(?!\()/g)) used.add(m[1]);
  }
  for (const m of read('public/index.html').matchAll(/data-perm="([^"]+)"/g)) for (const p of m[1].split(/\s+/)) used.add(p);
  const unknown = [...used].filter((p) => p !== 'any' && !catalog.has(p) && !/\.(php|js|css|json|html)$/.test(p));
  assert.deepEqual(unknown, [], 'a permission that perm.php does not have');
});

test('every page of the router has a rule, and every menu item a permission', () => {
  const app = read('public/app.js');
  const names = new Set([...app.match(/const name = \{([^}]+)\}/)[1].matchAll(/'[^']*': '([a-z]+)'/g)].map((m) => m[1]));
  const { PAGE_PERMS } = load(null);
  for (const n of names) if (n !== 'run') assert.ok(PAGE_PERMS[n], `page «${n}» has no permission rule`);
  const html = read('public/index.html');
  const nav = html.split('<nav class="nav" id="nav">')[1].split('</nav>')[0];
  const links = [...nav.matchAll(/<a [^>]*>/g)].map((m) => m[0]);
  assert.ok(links.length >= 14);
  for (const a of links) assert.match(a, /data-perm="/, `a menu item without a permission: ${a}`);
});

test('the permissions decide the pages and the home page', () => {
  const none = load([]);
  assert.equal(none.homeRoute(), null);
  assert.equal(none.pageAllowed('leads'), false);
  const sales = load(['dash.view', 'leads.view', 'leads.add', 'leads.edit', 'leads.own_only', 'market.ads', 'market.prices']);
  assert.equal(sales.pageAllowed('leads'), true);
  assert.equal(sales.pageAllowed('users'), false);
  assert.equal(sales.pageAllowed('settings'), false);
  assert.equal(sales.pageAllowed('search'), false);
  assert.equal(sales.canAds(), true);
  assert.equal(sales.homeRoute(), '#/');
  const operator = load(['leads.add']);
  assert.equal(operator.pageAllowed('dash'), false);
  assert.equal(operator.pageAllowed('leads'), true, 'the plain «ثبت لید» form');
  assert.equal(operator.homeRoute(), '#/leads');
  assert.equal(operator.canAds(), false);
  const market = load(['market.ads', 'market.searches', 'market.bot']);
  assert.equal(market.pageAllowed('leads'), false);
  assert.equal(market.homeRoute(), '#/ads');
  const owner = load(['*']);
  for (const n of Object.keys(owner.PAGE_PERMS)) assert.equal(owner.pageAllowed(n), true);
  // the PC panel has no users: everything is open
  const pc = load(null);
  assert.equal(pc.can('users.manage'), true);
  assert.equal(pc.canAds(), true);
});
