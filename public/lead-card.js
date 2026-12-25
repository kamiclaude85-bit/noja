'use strict';
/* =========================================================
   The lead card (stage 3). One card for the desktop side panel and the phone drawer:
   header (name, phone, buttons, chips, why-line, slim steps) → «نتیجهٔ تماس» (three choices that only select,
   one orange «ثبت و لید بعدی») → tabs (تاریخچه، آگهی‌های جور، پرداخت و قرارداد، مشخصات).
   Uses the helpers of leads-page.js (ld*) and the rules of src/leads.js (L.act, L.queue).
   ========================================================= */

const LC = { tab: {}, res: {}, opt: {}, why: {}, whyNote: {} }; // per lead id: open tab, chosen result, talk option, lost reason, lost text
const LC_STEPS = [['new', 'تازه'], ['feasibility', 'امکان‌سنجی'], ['await_pay', 'منتظر پیش‌پرداخت'], ['active', 'پروندهٔ فعال']];

/** The raw Vardast wrapper («لید از وردست · اینستاگرام: @x» and «comment:») is hidden on screen; the stored text is not touched. */
function ldClean(text) {
  const src = String(text == null ? '' : text);
  const keep = [];
  for (let ln of src.split(/\r?\n/)) {
    ln = ln.trim();
    if (!ln || /^(لید از وردست|از وردست دوباره آمد|سفارش از وردست)/.test(ln)) continue;
    ln = ln.replace(/^اینستاگرام\s*:\s*@?[\w.]+\s*/, '').trim();
    ln = ln.replace(/^[\w.@-]{1,40}\s*:\s*/, '').trim();
    if (ln) keep.push(ln);
  }
  return keep.length ? keep.join('\n') : src;
}
const ldCarOf = (l) => {
  const m = l.want && l.want.models && l.want.models[0];
  if (m && m.label) return m.label;
  return (l.own && l.own.model) || '';
};
function ldBudgetOf(l) {
  const w = l.want || {};
  if (w.priceMax && w.priceMin) return `${ldFaPrice(w.priceMin)} تا ${ldFaPrice(w.priceMax)}`;
  if (w.priceMax) return `تا ${ldFaPrice(w.priceMax)}`;
  if (w.priceMin) return `از ${ldFaPrice(w.priceMin)}`;
  return '';
}
/** A lead already past «فعال» whose money still sits on the lead (no case): it keeps the visit/inspection buttons and the trade block. */
const ldLatePlain = (l) => !l.caseId && !l.inCase && ['visit', 'inspect', 'sale', 'transfer', 'settled'].includes(L.normStage(l.stage));

/** The four display steps of a buyer: stored stages are not changed; a step stays a button like before. */
function ldSlimSteps(l) {
  const ro = ldRO() || !L.isOpen(l) && l.stage !== L.HANDED;
  const idx = L.BUY_STAGES.findIndex((s) => s[0] === L.stageOf(l));
  const ci = l.stage === L.HANDED || idx >= 3 ? 3 : Math.max(0, idx);
  return h('div', { class: 'ld-stp slim', role: 'group', 'aria-label': 'مرحلهٔ لید' }, LC_STEPS.map(([k, label], i) => h('button', { type: 'button', class: `${i <= ci ? 'on' : ''}${i === ci ? ' cur' : ''}`, disabled: ro || null, title: `بردن به «${label}»`,
    onclick: async () => { const { patch, msg, blocked } = L.act(l, 'stage', { stage: k }, ldNow()); if (blocked) { toast(msg, 'err'); return; } if (await ldSend(l, patch, msg)) ldRefreshCard(l.id); } }, h('i'), label)));
}

/** The lead after this one in today's queue (or the first one that is not this lead). */
function ldNextId(id) {
  const { due } = L.queue(LD.data.leads, LD.plans, ldNow());
  const i = due.findIndex((x) => x.id === id);
  const nx = i >= 0 ? due[i + 1] : due[0];
  return nx && nx.id !== id ? nx.id : (due.find((x) => x.id !== id) || {}).id || null;
}

function ldCard(l) {
  const pl = LD.plans.get(l.id);
  const now = ldNow();
  const T = L.dayOf(now);
  const tel = L.phoneKey(l.phone) || String(l.phone || '').replace(/[^\d+]/g, '');
  const ro = ldRO();
  const open = L.isOpen(l);
  const nx = pl ? Math.max(T, pl.day) : null;
  const created = Number(l.createdAt) || null;
  const callable = open && l.type !== 'partner' && !ro;

  // ----- header -----
  const car = ldCarOf(l);
  const budget = ldBudgetOf(l);
  const chips = [];
  if (l.type && l.type !== 'buyer') chips.push(ldChip(L.TYPES[l.type] || '', `t-${l.type}`));
  if (car) chips.push(h('span', { class: 'ld-pill car' }, icon('car', 'sm'), car));
  if (budget) chips.push(h('span', { class: 'ld-pill' }, budget));
  if (l.source) chips.push(h('span', { class: 'ld-pill' }, l.source));
  if (l.assignedToName) chips.push(h('span', { class: 'ld-pill' }, icon('user', 'sm'), l.assignedToName));
  if (l.urgent && !(pl && pl.kind === 'urgent')) chips.push(ldChip(l.urgentWhy ? `فوری · ${l.urgentWhy}` : 'فوری', 'urgent'));
  if (l.smsOnly) chips.push(ldChip('فقط پیامک', 'sms'));
  if (l.incomplete && l.incomplete.length) chips.push(ldChip('نیازسنجی ناقص', 'warn'));
  if (!open) chips.push(ldChip(L.stageLabel(l) + (l.stage === 'lost' ? ` · ${l.lostReason || 'ثبت نشده'}` : ''), l.stage === 'lost' ? 'lost' : 'done'));
  if (l.stage === L.HANDED && l.caseId && can('cases.view')) chips.push(h('a', { class: 'ld-pill done', href: `#/cases?id=${encodeURIComponent(l.caseId)}` }, 'باز کردن پرونده'));
  if (L.legacyUnpaid(l)) chips.push(ldChip('پرداخت ثبت نشده', 'warn'));
  const top = h('div', { class: 'ld-top' },
    h('div', { class: 'ld-hd' }, h('span', { class: 'ld-av lg' }, ldIni(l)),
      h('div', { class: 'ld-hd-t' }, h('h2', null, ldName(l)),
        h('div', { class: 'ld-ph', dir: 'ltr' }, l.phone || ''),
        l.instagram ? h('div', { class: 'ld-ig latin', dir: 'ltr' }, '@' + String(l.instagram).replace(/^@/, '')) : null),
      h('div', { class: 'ld-hd-a' },
        tel ? h('a', { class: 'btn primary sm ld-call', href: `tel:${tel}` }, icon('phone', 'sm'), 'تماس') : null,
        tel ? h('a', { class: 'btn sm', href: `sms:${tel}` }, icon('note', 'sm'), 'پیامک') : null,
        ldReferBtn(l),
        ro ? null : h('button', { class: 'btn sm', type: 'button', onclick: () => { LD.edit[l.id] = !LD.edit[l.id]; ldRefreshCard(l.id); } }, LD.edit[l.id] ? 'بستن ویرایش' : 'ویرایش'),
        ro || !ldCanHandoff(l) ? null : h('button', { class: 'btn sm ld-paid', type: 'button', onclick: () => ldHandoffDialog(l) }, icon('check', 'sm'), 'پرداخت شد'))),
    h('div', { class: 'ld-chips' }, chips, pl ? h('span', { class: `ld-why k-${pl.spread ? 'spread' : pl.kind}` }, ldWhy(pl)) : null),
    l.type !== 'partner' && open || l.stage === L.HANDED ? (l.type === 'seller' ? ldStepper(l, false) : ldSlimSteps(l)) : null,
    l.type === 'trade' && open ? ldStepper(l, true) : null);

  // ----- result of the call -----
  const ta = h('textarea', { rows: 3, maxlength: 1000, 'aria-label': 'یادداشت', placeholder: l.type === 'partner' ? 'یادداشت دربارهٔ این همکار' : 'یادداشت تماس؛ مثلاً: بودجه را ۳ میلیارد کرد، شنبه زنگ بزنم', value: LD.draft[l.id] || '' });
  const resBar = h('div', { class: 'ld-res', role: 'group', 'aria-label': 'نتیجهٔ تماس' });
  const extra = h('div', { class: 'ld-res-x' });
  const sumLine = h('span', { class: 'ld-sum muted' });
  const saveBtn = h('button', { class: 'btn accent ld-save', type: 'button' }, 'ثبت و لید بعدی');
  const MODES = [...(l.smsOnly ? [['sms', 'پیامک فرستادم']] : []), ['talk', 'صحبت شد'], ['na', 'جواب نداد'], ['lost', 'منصرف']];
  const k = pl ? pl.k : 0;
  const path = L.stagesOf(l.type, false);
  const ci = path.findIndex((s) => s[0] === (l.stage || 'new'));
  const buyer = l.type !== 'seller';
  const nxBox = h('div', { class: 'chips ld-nx' });
  const nxl = h('div', { class: 'ld-nxl muted' });

  const drawNext = () => {
    const text = ta.value;
    const a = text ? (L.parseDays(text, now) || L.parseHour(text, now)) : null;
    const pk = LD.pick[l.id];
    const mode = LC.res[l.id];
    const chip = (label, val, cls) => h('button', { type: 'button', class: `chip-btn${cls ? ` ${cls}` : ''}`, 'aria-pressed': String(pk === val || (val === undefined && pk == null)),
      onclick: () => { if (val === undefined) delete LD.pick[l.id]; else LD.pick[l.id] = val; drawNext(); } }, label);
    nxBox.replaceChildren(chip(mode === 'na' ? 'خودکار (ریتم تلاش)' : a ? `از متن: «${a.m}»` : 'خودکار', undefined, 'auto'),
      ...L.HCHIPS.filter(([, c]) => L.atOf(c, now)).map(([t, c]) => chip(t, c)), ...L.CHIPS.map(([t, d]) => chip(t, d)));
    if (mode === 'na') {
      nxl.textContent = pk == null ? (k + 1 < 6 ? `تلاش ${L.fa(k + 2)} به‌صورت خودکار` : 'بازگشت ماهانه') : '';
      if (pk != null) { const r = L.nextOf(l, { pick: pk }, now); nxl.textContent = r.at ? `تماس بعدی: امروز ساعت ${L.clock(r.at)}` : `تماس بعدی: ${L.relDay(L.dayOf(now) + r.d, now)}`; }
    } else {
      const r = L.nextOf(l, { text, pick: pk }, now);
      nxl.textContent = r.at ? `قدم بعدی: امروز ساعت ${L.clock(r.at)} (تا آن موقع در «بعداً امروز»)` : `قدم بعدی: ${L.relDay(L.dayOf(now) + r.d, now)}${r.src === 'stage' ? ' — پیش‌فرض مرحله' : ''}`;
    }
    summary();
  };
  const summary = () => {
    const mode = LC.res[l.id];
    const pk = LD.pick[l.id];
    let t = 'نتیجهٔ تماس را انتخاب کن';
    if (mode === 'talk') t = `صحبت شد${LC.opt[l.id] ? ' · ' + { sent: 'گزینه فرستادم', visit: 'قرار بازدید', pay: 'رفت برای پیش‌پرداخت' }[LC.opt[l.id]] : ''} · ${nxl.textContent.replace(/^قدم بعدی: /, '')}`;
    else if (mode === 'sms') t = `پیامک فرستادم · ${nxl.textContent.replace(/^قدم بعدی: /, '')}`;
    else if (mode === 'na') t = `جواب نداد · ${pk == null ? (k + 1 < 6 ? `تلاش ${L.fa(k + 2)} خودکار` : 'بازگشت ماهانه') : nxl.textContent.replace(/^تماس بعدی: /, '')}${L.SMS_AT.includes(k + 1) ? ' · پیامک می‌رود' : ''}`;
    else if (mode === 'lost') t = LC.why[l.id] ? `منصرف · ${LC.why[l.id]}` : 'منصرف · دلیل را انتخاب کن';
    sumLine.textContent = t;
  };
  const drawRes = () => {
    const mode = LC.res[l.id];
    for (const b of resBar.children) b.setAttribute('aria-pressed', String(b.dataset.m === mode));
    const parts = [];
    if (mode === 'talk' && buyer) {
      const opt = (key, label) => h('button', { type: 'button', class: 'chip-btn', 'aria-pressed': String(LC.opt[l.id] === key), onclick: () => { LC.opt[l.id] = LC.opt[l.id] === key ? '' : key; drawRes(); } }, label);
      parts.push(h('div', { class: 'ld-opts' }, h('span', { class: 'muted' }, 'اختیاری:'), opt('sent', 'گزینه فرستادم'), opt('visit', 'قرار بازدید'), ci >= 0 && ci < path.findIndex((s) => s[0] === 'await_pay') ? opt('pay', 'رفت برای پیش‌پرداخت') : null));
    }
    if (mode === 'lost') {
      const why = (r) => h('button', { type: 'button', class: 'chip-btn', 'aria-pressed': String(LC.why[l.id] === r), onclick: () => { LC.why[l.id] = r; drawRes(); } }, r);
      const note = h('input', { 'aria-label': 'توضیح دلیل', maxlength: 200, placeholder: 'دلیل را کوتاه بنویس', value: LC.whyNote[l.id] || '', oninput: (e) => { LC.whyNote[l.id] = e.target.value; } });
      parts.push(h('div', { class: 'ld-why-box' }, h('b', null, 'دلیل انصراف (لازم است)'), h('div', { class: 'chips' }, L.LOST_REASONS.map(why)), LC.why[l.id] === 'سایر' ? note : null));
    }
    if (mode === 'talk' || mode === 'na' || mode === 'sms') { parts.push(nxBox, nxl); drawNext(); }
    extra.replaceChildren(...parts);
    summary();
    saveBtn.disabled = !mode;
  };
  ta.addEventListener('input', () => { LD.draft[l.id] = ta.value; ldKeepDraft(); if (['talk', 'sms'].includes(LC.res[l.id])) drawNext(); });
  for (const [m, label] of MODES) resBar.append(h('button', { type: 'button', class: `ld-rb m-${m}`, 'data-m': m, 'aria-pressed': 'false', onclick: () => { LC.res[l.id] = LC.res[l.id] === m ? '' : m; if (m !== 'talk') LC.opt[l.id] = ''; drawRes(); } }, label));

  const finish = async (patch, msg, advance) => {
    const nextId = advance ? ldNextId(l.id) : null;
    const done = await ldSend(l, patch, msg);
    if (!done) return;
    delete LD.draft[l.id]; delete LD.pick[l.id]; delete LC.res[l.id]; delete LC.opt[l.id]; delete LC.why[l.id]; delete LC.whyNote[l.id]; ldKeepDraft();
    if (!advance) { ldRefreshCard(l.id); return; }
    LD.done++;
    if (nextId && ldLead(nextId)) { LD.cur = nextId; ldOpen(nextId); ldDraw(); } else { LD.cur = null; if (overlay && overlay.kind === 'lead') closeOverlay(); ldDraw(); toast('لید بعدی در صف امروز نیست'); }
  };
  saveBtn.onclick = async () => {
    const mode = LC.res[l.id];
    if (!mode) { toast('نتیجهٔ تماس را انتخاب کن', 'err'); return; }
    const o = { text: ta.value, pick: LD.pick[l.id] };
    let kind = mode;
    if (mode === 'talk') kind = LC.opt[l.id] === 'sent' ? 'sent' : LC.opt[l.id] === 'visit' ? 'visit' : 'talk';
    if (mode === 'lost') { o.reason = LC.why[l.id] || ''; o.reasonNote = LC.whyNote[l.id] || ''; }
    const r = L.act(l, kind, o, ldNow());
    if (r.blocked) { toast(r.msg, 'err'); return; }
    if (!r.patch) return;
    if (mode === 'talk' && LC.opt[l.id] === 'pay') {
      r.patch.set.stage = 'await_pay';
      r.patch.notes.push({ id: L.noteId(), t: ldNow(), kind: 'event', text: 'مرحله: منتظر پیش‌پرداخت/قرارداد' });
    }
    saveBtn.disabled = true;
    await finish(r.patch, r.msg, true);
    saveBtn.disabled = false;
  };
  const noteBtn = h('button', { class: 'btn sm', type: 'button', onclick: async () => {
    const r = L.act(l, 'note', { text: ta.value }, ldNow());
    if (!r.patch) { toast('اول یادداشت را بنویس', 'err'); return; }
    await finish(r.patch, r.msg, false);
  } }, 'فقط یادداشت');

  const resBlock = callable ? [
    h('div', { class: 'ld-resh' }, h('h3', { class: 'd-h' }, 'نتیجهٔ تماس'), resBar)] : [];
  const noteOnly = !callable && !ro ? h('div', { class: 'ld-cmp' }, h('h3', { class: 'd-h' }, 'یادداشت'), ta,
    h('div', { class: 'ld-acts' }, noteBtn, !open && l.type !== 'partner' && l.stage !== L.HANDED ? h('button', { class: 'btn sm', type: 'button', onclick: async () => {
      const r = L.act(l, 'reopen', {}, ldNow()); await finish(r.patch, r.msg, false); } }, 'باز کردن دوباره') : null)) : null;

  // ----- tabs -----
  const mt = l.type !== 'seller' && l.type !== 'partner' && l.want ? ldMatchOf(l) : null;
  const tabs = [['hist', 'تاریخچه'],
    ...(l.type !== 'partner' ? [['match', l.type === 'seller' ? 'خریداران جور' : `آگهی‌های جور${mt && mt.total != null ? ` (${fa(mt.total)})` : ''}`]] : []),
    ...(['buyer', 'trade', undefined].includes(l.type) ? [['pay', 'پرداخت و قرارداد']] : []), ['spec', 'مشخصات']];
  if (!tabs.find((t) => t[0] === LC.tab[l.id])) LC.tab[l.id] = 'hist';
  const panel = h('div', { class: 'ld-panel' });
  const tabBar = h('div', { class: 'stage-tabs ld-ctabs', role: 'tablist' });
  const drawTab = () => {
    const cur = LC.tab[l.id];
    for (const b of tabBar.children) b.setAttribute('aria-selected', String(b.dataset.t === cur));
    panel.replaceChildren(...ldTabBody(l, cur, { pl, now, T, nx, created }).filter(Boolean));
  };
  for (const [key, label] of tabs) tabBar.append(h('button', { type: 'button', role: 'tab', 'data-t': key, 'aria-selected': 'false', onclick: () => { LC.tab[l.id] = key; drawTab(); } }, label));

  const mid = h('div', { class: 'ld-mid' },
    LD.edit[l.id] && !ro ? ldEditForm(l) : null,
    callable ? ta : null, noteOnly, callable ? extra : null,
    tabBar, panel);
  const bar = callable ? h('div', { class: 'ld-savebar' }, sumLine, h('div', { class: 'ld-savebtns' }, noteBtn, saveBtn)) : null;
  const card = h('div', { class: `ld-card ld2${LD.edit[l.id] && !ro ? ' ld-editing' : ''}`, 'data-lead': l.id }, top, ...resBlock, mid, bar);
  drawRes();
  drawTab();
  return card;
}

/** What one tab shows. */
function ldTabBody(l, tab, { pl, now, T, nx, created }) {
  const open = L.isOpen(l);
  if (tab === 'match') return [(l.type === 'seller' ? (typeof ldSellerCars === 'function' ? ldSellerCars(l) : null) : ldMatches(l)) || h('div', { class: 'muted' }, 'برای جور کردن، مدل یا بودجهٔ مشتری لازم است (در «ویرایش»).')];
  if (tab === 'pay') return [ldPayBlock(l), ldLatePlain(l) && typeof ldTradeBlock === 'function' ? ldTradeBlock(l) : null];
  if (tab === 'spec') {
    const cells = [
      ['منبع', l.source || '—'],
      ['ثبت', created ? `${L.ago(created, now)} · ${L.jd(created)}` : '—'],
      ['اینستاگرام', l.instagram ? h('span', { class: 'latin', dir: 'ltr' }, l.instagram) : '—'],
      ['شهر', l.city || (l.want && l.want.visitCity) || '—'],
      ['مسئول', l.assignedToName || '—'],
      ['قدم بعدی', nx != null ? `${L.relDay(nx, now)}${l.callRetryAt && nx === T ? ` · ساعت ${L.clock(l.callRetryAt)}` : ''}` : (l.type === 'partner' ? 'همکار، بی‌صف' : 'بسته شده')],
    ];
    return [h('div', { class: 'ld-need' }, ldWantBlock(l)),
      l.request ? h('blockquote', { class: 'ld-req' }, ldClean(l.request)) : null,
      h('div', { class: 'ld-facts' }, cells.map(([k, v]) => h('div', null, h('span', null, k), h('b', null, v))))];
  }
  // history: the cadence of unanswered calls, then the timeline
  const cad = pl && pl.k ? h('div', { class: 'ld-cad' }, [1, 2, 3, 4, 5, 6].map((i) => h('i', { class: `${i <= pl.k ? 'f' : i === pl.k + 1 ? 'n' : ''}${L.SMS_AT.includes(i) ? ' s' : ''}`, title: L.SMS_AT.includes(i) ? 'پیامک بعد از این تلاش' : '' }, L.fa(i))),
    h('span', null, `${L.fa(pl.k)} بار جواب نداده${pl.k < 6 ? ` · تلاش بعدی ${L.relDay(Math.max(T, pl.day), now)}` : ''}`)) : null;
  const notes = (l.notes || []).slice().sort((a, b) => b.t - a.t);
  const tl = notes.length ? h('ul', { class: 'timeline ld-tl' }, notes.map((n) => h('li', { class: `k-${n.kind}${n.na ? ' na' : ''}` }, h('span', { class: 'tl-dot' }),
    h('div', null, h('div', { class: 'tl-text' }, ldClean(n.text)), h('small', { class: 'muted' }, `${L.ago(n.t, now)} · ${timeFa(n.t)}${n.by ? ` · ${n.by}` : ''}`))))) : h('div', { class: 'muted' }, 'هنوز یادداشتی نیست');
  void open;
  return [cad, tl];
}
