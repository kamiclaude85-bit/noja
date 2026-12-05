const fs=require('fs');const f='tests/access.test.js';let s=fs.readFileSync(f,'utf8');
const a="vm.runInContext(`${read('public/access.js')}\nthis.api = { can, canAny, canAds, pageAllowed, homeRoute, PAGE_PERMS };`, ctx);";
if(!s.includes(a))throw new Error('anchor');
s=s.replace(a,()=>"vm.runInContext(`${read('public/access.js')}\nthis.api = { can, canAny, canAds, pageAllowed, homeRoute, PAGE_PERMS };`, ctx);\n  ctx.App.perms = perms; // (access.js starts with none: the PC panel)");
fs.writeFileSync(f,s);
