/*
 * Phase 3A — the money pages of the online panel: «معاملات و طلب‌ها» (#/receivables), «دفتر هزینه و برداشت» (#/ledger),
 * «حساب کارشناس‌ها» (#/experts-acc), «گزارش ماهانه» (#/finance-report), the «صندوق‌ها» settings and the «معامله»
 * part of the lead drawer. Every number comes from the server (host/lib/finance.php): nothing is computed here.
 */
'use strict';

const FN = { users: null, funds: null, partners: null, cats: null, today: '', recv: null };
const fnT = (n) => `${fa(Math.round(Number(n) || 0))} تومان`;
const fnN = (n) => fa(Math.round(Number(n) || 0));
const FN_TYPES = { expense: 'هزینهٔ سربار', draw: 'برداشت شریک', contribution: 'آوردهٔ شریک', transfer: 'انتقال بین صندوق‌ها', expert_payout: 'پرداخت به کارشناس', source_payout: 'پرداخت به منبع' };
const FN_KIND = { deal: 'معامله', lost: 'منصرف (پیش‌پرداخت ماند)' };
const fnMonthFa = (m) => { const [y, mo] = String(m || '').split('/').map(Number); return y ? `${L.MN[mo - 1]} ${faDigits(y)}` : ''; };
const fnCan = (p) => !!App.host && (!App.perms || can(p));

/** The lists the forms need (funds, users, partners, categories), from the ledger answer. */
async function fnLists(force) {
  if (FN.users && !force) return;
  const r = await api('/api/finance/ledger');
  Object.assign(FN, { users: r.users, funds: r.funds, partners: r.partners, cats: r.cats, sources: r.sources || [], today: r.today, rows: r.rows, myPartner: r.myPartner || '' });
}

function fnMonthPicker(months, cur, go) {
  return h('select', { 'aria-label': 'ماه', onchange: (e) => go(e.target.value) }, months.slice().reverse().map((m) => h('option', { value: m, selected: m === cur || null }, fnMonthFa(m))));
}
const fnKpi = (label, v, cls) => h('div', { class: `fn-kpi${cls ? ` ${cls}` : ''}` }, h('span', null, label), h('b', { class: 'num' }, fnT(v)));

// ---------- the late receivables badge ----------
async function fnRecvBadge() {
  if (!fnCan('finance.view')) return;
  try {
    const r = await api('/api/finance/receivables');
    FN.recv = r;
    for (const b of $$('[data-badge="recv"]')) { b.hidden = !r.late; b.textContent = r.late ? fa(r.late) : ''; b.title = `${fa(r.late)} طلب عقب‌افتاده`; }
  } catch (_) { /* offline */ }
}
setTimeout(fnRecvBadge, 4000);
setInterval(() => { if (!document.hidden) fnRecvBadge(); }, 300000);

// ---------- receivables ----------
async function renderReceivables(view) {
  if (!view) return;
  view.replaceChildren(h('div', { class: 'page' }, h('div', { class: 'skeleton' })));
  let r;
  try { r = await api('/api/finance/receivables'); } catch (e) { if (view.isConnected) view.replaceChildren(h('div', { class: 'page' }, h('div', { class: 'empty' }, e.message))); return; }
  if (!view.isConnected) return;
  if (!LD.loaded) ldLoad().catch(() => {});
  const list = r.list.slice().sort((a, b) => (b.late - a.late) || (b.remaining - a.remaining));
  view.replaceChildren(h('div', { class: 'page fn-page' },
    pageHead('معاملات و طلب‌ها', 'خریدارانی که بعد از مبایعه‌نامه هنوز بدهی دارند. «عقب‌افتاده» یعنی بیش از ۳ روز از مبایعه‌نامه گذشته.'),
    h('div', { class: 'fn-kpis' }, fnKpi('جمع طلب', r.total), h('div', { class: `fn-kpi${r.late ? ' bad' : ''}` }, h('span', null, 'عقب‌افتاده'), h('b', { class: 'num' }, fa(r.late)))),
    list.length ? h('section', { class: 'card' }, h('ul', { class: 'fn-list' }, list.map((x) => h('li', { class: `fn-row${x.late ? ' late' : ''}`, tabindex: 0, role: 'button',
      onclick: async () => { if (!LD.loaded) await ldLoad(); if (ldLead(x.leadId)) ldOpen(x.leadId); else toast('این لید در فهرست شما نیست.', 'err'); } },
      h('div', { class: 'fn-main' }, h('b', null, x.leadName, x.late ? ldChip('عقب‌افتاده', 'urgent') : null), h('small', { class: 'muted' }, [x.owner, x.saleDate ? `مبایعه‌نامه ${faDigits(x.saleDate)}` : ''].filter(Boolean).join(' · '))),
      h('div', { class: 'fn-nums' }, h('small', null, `صورت‌حساب ${fnT(x.billed)}`), h('small', null, `پرداخت‌شده ${fnT(x.paid - x.refunds)}`), h('b', null, `مانده ${fnT(x.remaining)}`)))))) :
      h('div', { class: 'empty' }, icon('check'), h('b', null, 'طلبی نمانده'))));
}

const FN_START_DATE = '1405/09/01';
const fnLatin = (s) => String(s || '').replace(/[۰-۹]/g, (c) => c.charCodeAt(0) - 0x06F0).replace(/[٠-٩]/g, (c) => c.charCodeAt(0) - 0x0660);
/** A date field that takes digits only and shows YYYY/MM/DD. `check()` returns '' (ok) or a short Persian message, shown under the field. */
function fnDateField(value, { placeholder = '۱۴۰۵/۰۹/۱۶', empty = false, min = FN_START_DATE } = {}) {
  const msg = h('small', { class: 'form-error', role: 'alert' });
  const fmt = (s) => { const d = fnLatin(s).replace(/^(\d{4})\/(\d)\//, '$1/0$2/').replace(/\D/g, '').slice(0, 8); return d.length > 6 ? `${d.slice(0, 4)}/${d.slice(4, 6)}/${d.slice(6)}` : d.length > 4 ? `${d.slice(0, 4)}/${d.slice(4)}` : d; };
  const input = h('input', { dir: 'ltr', inputmode: 'numeric', autocomplete: 'off', maxlength: 10, placeholder, value: fmt(value || ''), oninput: (e) => { e.target.value = fmt(e.target.value); msg.textContent = ''; }, onblur: (e) => { if (/^\d{4}\/\d{2}\/\d$/.test(e.target.value)) e.target.value = `${e.target.value.slice(0, 8)}0${e.target.value.slice(8)}`; } });
  const check = () => {
    const v = input.value; msg.textContent = '';
    if (!v && empty) return '';
    const bad = (t) => { msg.textContent = t; return t; };
    if (v.replace(/\D/g, '').length !== 8) return bad('تاریخ باید مثل ۱۴۰۵/۰۹/۱۶ باشد (۸ رقم).');
    const [y, m, d] = v.split('/').map(Number);
    if (y < 1400 || y > 1499) return bad('سال باید بین ۱۴۰۰ و ۱۴۹۹ باشد.');
    if (m < 1 || m > 12) return bad('ماه باید بین ۱ و ۱۲ باشد.');
    if (d < 1 || d > 31) return bad('روز باید بین ۱ و ۳۱ باشد.');
    if (min && v < min) return bad(`این تاریخ قبل از شروع حساب‌هاست؛ از ${faDigits(min)} به بعد وارد کنید.`);
    return '';
  };
  return { input, msg, check, el: h('div', { style: 'display:flex;flex-direction:column;gap:4px' }, input, msg) };
}

// ---------- ledger ----------
const FN_CAT_FUND = { 'تبلیغات': 'تبلیغات', 'اجاره': 'اجاره دفتر' };
function fnLedgerDialog(row, preset, done) {
  const r = { type: 'expense', ...(preset || {}), ...(row || {}) };
  const f = (t, el) => h('label', { class: 'field' }, h('span', null, t), el);
  const type = h('select', null, Object.entries(FN_TYPES).map(([k, t]) => h('option', { value: k, selected: k === r.type || null }, t)));
  const fundOpts = (sel) => FN.funds.map((x) => h('option', { value: x.id, selected: x.id === sel || null }, x.name + (x.retiredFrom ? ' (غیرفعال)' : '')));
  const fund = h('select', null, fundOpts(r.fundId));
  const toFund = h('select', null, fundOpts(r.toFundId));
  const src = h('select', null, (FN.sources || []).map((x) => h('option', { value: x.id, selected: x.id === r.sourceId || null }, x.name + (x.active ? '' : ' (غیرفعال)'))));
  const user = h('select', null, FN.users.map((u) => h('option', { value: u.id, selected: u.id === r.userId || null }, u.name)));
  const partner = h('select', null, FN.partners.map((p) => h('option', { value: p, selected: p === r.partner || null }, p)));
  const paidSel = row ? (r.paidBy || '') : (FN.myPartner || '');
  const paidBy = h('select', null, h('option', { value: '' }, 'صندوق شرکت'), FN.partners.map((p) => h('option', { value: p, selected: p === paidSel || null }, p)));
  const amount = moneyInput({ value: r.amount || '', placeholder: 'تومان' });
  const date = fnDateField(r.date || FN.today);
  const cat = h('select', null, FN.cats.map((c) => h('option', { value: c, selected: c === r.cat || null }, c)));
  const catFund = () => { const want = FN_CAT_FUND[cat.value]; const x = want && FN.funds.find((z) => z.name === want && !z.retiredFrom); if (x) fund.value = x.id; };
  cat.addEventListener('change', catFund);
  if (!row && !(preset && preset.fundId)) catFund();
  const desc = h('input', { value: r.desc || '', placeholder: 'شرح' });
  const rows = { fund: f('از صندوق', fund), toFund: f('به صندوق', toFund), user: f('کارشناس', user), src: f('منبع', src), partner: f('شریک', partner), paidBy: f('پرداخت‌کننده', paidBy), cat: f('دسته', cat) };
  const sync = () => {
    const t = type.value;
    rows.fund.hidden = t === 'expert_payout' || t === 'source_payout';
    rows.src.hidden = t !== 'source_payout';
    rows.fund.querySelector('span').textContent = t === 'contribution' ? 'به صندوق' : 'از صندوق';
    rows.toFund.hidden = t !== 'transfer';
    rows.user.hidden = t !== 'expert_payout';
    rows.partner.hidden = t !== 'draw' && t !== 'contribution';
    rows.paidBy.hidden = t !== 'expense';
    rows.cat.hidden = t !== 'expense';
  };
  type.addEventListener('change', sync); sync();
  const err = h('p', { class: 'form-error', role: 'alert' });
  openDialog(row ? 'ویرایش ردیف دفتر' : 'ردیف تازهٔ دفتر', h('div', { style: 'display:flex;flex-direction:column;gap:10px' },
    f('نوع', type), rows.fund, rows.toFund, rows.user, rows.src, rows.partner, rows.paidBy, f('مبلغ (تومان)', amount), f('تاریخ', date.el), rows.cat, f('شرح', desc), err), (close) => [
    h('button', { class: 'btn', type: 'button', onclick: close }, 'انصراف'),
    h('button', { class: 'btn primary', type: 'button', onclick: async (e) => {
      err.textContent = '';
      if (date.check()) return;
      // only the fields that are visible for this type go out
      const t = type.value;
      const body = { type: t, amount: moneyDigits(amount.value), date: date.input.value, desc: desc.value };
      if (t !== 'expert_payout' && t !== 'source_payout') body.fundId = fund.value;
      if (t === 'source_payout') body.sourceId = src.value;
      if (t === 'transfer') body.toFundId = toFund.value;
      if (t === 'expert_payout') body.userId = user.value;
      if (t === 'draw' || t === 'contribution') body.partner = partner.value;
      if (t === 'expense') { body.paidBy = paidBy.value; body.cat = cat.value; }
      const btn = e.currentTarget; // null after an await
      btn.disabled = true;
      try {
        await api(row ? `/api/finance/ledger/${row.id}` : '/api/finance/ledger', { method: 'POST', body });
        close(); toast('ثبت شد.'); if (done) done();
      } catch (ex) { err.textContent = ex.message; } finally { btn.disabled = false; }
    } }, 'ثبت')]);
}

async function renderLedger(view, params) {
  if (!view) return;
  view.replaceChildren(h('div', { class: 'page' }, h('div', { class: 'skeleton' })));
  try { await fnLists(true); } catch (e) { if (view.isConnected) view.replaceChildren(h('div', { class: 'page' }, h('div', { class: 'empty' }, e.message))); return; }
  if (!view.isConnected) return;
  const month = (params && params.get('month')) || '';
  const months = Array.from(new Set(FN.rows.map((r) => r.date.slice(0, 7)))).sort();
  const rows = FN.rows.filter((r) => !month || r.date.startsWith(month)).slice().reverse();
  const fundName = (id) => (FN.funds.find((x) => x.id === id) || {}).name || '';
  const userName = (id) => (FN.users.find((x) => x.id === id) || {}).name || '';
  const sourceName = (id) => ((FN.sources || []).find((x) => x.id === id) || {}).name || '';
  const edit = fnCan('finance.edit');
  const reload = () => renderLedger(view, params);
  view.replaceChildren(h('div', { class: 'page fn-page' },
    pageHead('دفتر هزینه و برداشت', 'هزینه‌های سربار، برداشت و آوردهٔ شریک‌ها، انتقال بین صندوق‌ها و پرداخت به کارشناس‌ها. هر تغییر در لاگ فعالیت می‌ماند.',
      [edit ? h('button', { class: 'btn primary', type: 'button', onclick: () => fnLedgerDialog(null, null, reload) }, icon('plus', 'sm'), 'ردیف تازه') : null]),
    h('div', { class: 'toolbar' }, h('select', { 'aria-label': 'ماه', onchange: (e) => { location.hash = e.target.value ? `#/ledger?month=${e.target.value}` : '#/ledger'; } },
      h('option', { value: '' }, 'همهٔ ماه‌ها'), months.slice().reverse().map((m) => h('option', { value: m, selected: m === month || null }, fnMonthFa(m))))),
    rows.length ? h('section', { class: 'card' }, h('ul', { class: 'fn-list' }, rows.map((r) => h('li', { class: 'fn-row' },
      h('div', { class: 'fn-main' },
        h('b', null, FN_TYPES[r.type] || r.type, r.cat ? ldChip(r.cat, '') : null),
        h('small', { class: 'muted' }, [faDigits(r.date), r.type === 'transfer' ? `${fundName(r.fundId)} ← ${fundName(r.toFundId)}` : r.type === 'expert_payout' ? userName(r.userId) : r.type === 'source_payout' ? sourceName(r.sourceId) : fundName(r.fundId), r.type === 'draw' || r.type === 'contribution' ? r.partner : '', r.type === 'expense' && r.paidBy ? `پرداخت: ${r.paidBy}` : '', r.desc, r.by ? `ثبت: ${r.by}` : ''].filter(Boolean).join(' · '))),
      h('div', { class: 'fn-nums' }, h('b', { class: r.type === 'contribution' ? 'good' : '' }, fnT(r.amount)),
        edit ? h('span', { class: 'fn-act' },
          h('button', { class: 'btn ghost sm', type: 'button', onclick: () => fnLedgerDialog(r, null, reload) }, 'ویرایش'),
          h('button', { class: 'btn ghost sm', type: 'button', onclick: async () => { if (!confirm('این ردیف حذف شود؟')) return; try { await api(`/api/finance/ledger/${r.id}`, { method: 'DELETE' }); toast('حذف شد.'); reload(); } catch (e) { toast(e.message, 'err'); } } }, 'حذف')) : null))))) :
      h('div', { class: 'empty' }, icon('note'), h('b', null, 'ردیفی نیست'))));
}

// ---------- experts ----------
async function renderExpertsAcc(view, params) {
  if (!view) return;
  view.replaceChildren(h('div', { class: 'page' }, h('div', { class: 'skeleton' })));
  const month = (params && params.get('month')) || '';
  let r;
  try { r = await api(`/api/finance/experts${month ? `?month=${encodeURIComponent(month)}` : ''}`); if (fnCan('finance.edit')) await fnLists(); } catch (e) { if (view.isConnected) view.replaceChildren(h('div', { class: 'page' }, h('div', { class: 'empty' }, e.message))); return; }
  if (!view.isConnected) return;
  const go = (m) => { location.hash = `#/experts-acc?month=${m}`; };
  view.replaceChildren(h('div', { class: 'page fn-page' },
    pageHead('حساب کارشناس‌ها', 'سهم هر کارشناس از پول رسیدهٔ معامله‌ها (به نسبت هر پرداخت، در ماه همان پرداخت)، پرداخت‌شده به او، و مانده.', [fnMonthPicker(r.months, r.month, go)]),
    r.experts.length ? r.experts.map((x) => h('section', { class: 'card' },
      h('div', { class: 'card-h' }, h('h2', null, x.name), fnCan('finance.edit') ? h('button', { class: 'btn sm', type: 'button', onclick: () => fnLedgerDialog(null, { type: 'expert_payout', userId: x.userId, amount: Math.max(0, x.balance) }, () => renderExpertsAcc(view, params)) }, icon('plus', 'sm'), 'ثبت پرداخت') : null),
      h('div', { class: 'fn-kpis' }, fnKpi(`سهم ${fnMonthFa(r.month)}`, x.earned), fnKpi(`پرداخت ${fnMonthFa(r.month)}`, x.paid), fnKpi('ماندهٔ کل', x.balance, x.balance > 0 ? 'warn' : '')),
      x.deals.length ? h('ul', { class: 'fn-list' }, x.deals.map((d) => h('li', { class: 'fn-row' }, h('div', { class: 'fn-main' }, h('b', null, d.leadName), h('small', { class: 'muted' }, `${faDigits(d.date)} · پول رسیده ${fnT(d.income)}`)), h('div', { class: 'fn-nums' }, h('b', null, fnT(d.share)))))) : h('p', { class: 'muted' }, 'این ماه سهمی نداشت.'))) :
      h('div', { class: 'empty' }, icon('user'), h('b', null, 'هنوز سهمی ثبت نشده'), h('span', { class: 'muted' }, 'درصد هر کارشناس در «تنظیمات ← صندوق‌ها» است.'))));
}

// ---------- the monthly report ----------
async function renderFinanceReport(view, params) {
  if (!view) return;
  view.replaceChildren(h('div', { class: 'page' }, h('div', { class: 'skeleton' })));
  const month = (params && params.get('month')) || '';
  let r;
  try { r = await api(`/api/finance/report${month ? `?month=${encodeURIComponent(month)}` : ''}`); } catch (e) { if (view.isConnected) view.replaceChildren(h('div', { class: 'page' }, h('div', { class: 'empty' }, e.message))); return; }
  if (!view.isConnected) return;
  const s = r.summary;
  const go = (m) => { location.hash = `#/finance-report?month=${m}`; };
  const table = (head, rows) => h('div', { class: 'tablewrap' }, h('table', { class: 'fn-tb' }, h('thead', null, h('tr', null, head.map((x) => h('th', null, x)))),
    h('tbody', null, rows.length ? rows : h('tr', { class: 'emptyrow' }, h('td', { colspan: head.length }, 'موردی نیست')))));
  view.replaceChildren(h('div', { class: 'page fn-page fn-report' },
    h('div', { class: 'fn-printhead' }, h('img', { src: 'icons/cargozin-logo.png', alt: '' }), h('h1', null, `گزارش مالی ${fnMonthFa(r.month)}`)),
    pageHead(`گزارش ماهانه — ${fnMonthFa(r.month)}`, 'بر پایهٔ پول رسیده (نقدی): درآمد، سهم کارشناس و سود هر معامله در ماهی می‌نشیند که پولش رسیده. حساب‌ها از ۱۴۰۵/۰۹/۰۱.',
      [fnMonthPicker(r.months, r.month, go), h('button', { class: 'btn fn-noprint', type: 'button', onclick: () => { document.body.classList.add('fn-printing'); window.addEventListener('afterprint', () => document.body.classList.remove('fn-printing'), { once: true }); window.print(); } }, icon('download', 'sm'), 'چاپ')]),
    h('section', { class: 'card' }, h('div', { class: 'card-h' }, h('h2', null, 'خلاصه')),
      h('div', { class: 'fn-kpis' }, fnKpi('درآمد', s.income), fnKpi('هزینهٔ مستقیم', s.directCosts), fnKpi('سهم کارشناس‌ها', s.expertShares), s.sourceShares || r.sources.length ? fnKpi('سهم منبع‌ها', s.sourceShares) : null, fnKpi('هزینهٔ سربار', s.overhead), fnKpi('سود خالص', s.netProfit, s.netProfit < 0 ? 'bad' : 'good'))),
    h('section', { class: 'card' }, h('div', { class: 'card-h' }, h('h2', null, 'پیش‌پرداخت‌های امانی'), h('small', { class: 'muted' }, `${fa(r.held.count)} لید`)),
      h('p', { class: 'muted' }, 'پیش‌پرداختی که تا پایان این ماه هنوز نتیجه‌اش معلوم نیست (نه مبایعه‌نامه، نه منصرف). درآمد نیست و در صندوق‌ها هم نیست؛ در ماهی که لید به مبایعه‌نامه برسد یا منصرف شود، درآمد می‌شود.'),
      h('div', { class: 'fn-kpis' }, fnKpi('جمع امانی در پایان ماه', r.held.total)),
      r.held.list.length ? h('ul', { class: 'fn-list' }, r.held.list.map((x) => h('li', { class: 'fn-row' }, h('div', { class: 'fn-main' }, h('b', null, x.leadName)), h('div', { class: 'fn-nums' }, h('b', null, fnT(x.amount)))))) : null),
    h('section', { class: 'card' }, h('div', { class: 'card-h' }, h('h2', null, 'صندوق‌ها')),
      h('div', { class: 'fn-funds' }, r.funds.map((f) => h('div', { class: `fn-fund${f.active ? '' : ' off'}` },
        h('b', null, f.name, h('small', { class: 'muted' }, ` ${fa(f.pct)}٪${f.partner ? ' · شریک' : ''}${f.active ? '' : ' · غیرفعال'}`)),
        h('dl', null, [['ماندهٔ اول ماه', f.opening], ['سهم از سود', f.share], ['ورودی (آورده، انتقال)', f.in], ['خرج و برداشت', f.spend], ['انتقال به بیرون', f.out], ['مانده', f.balance], ['هدف ماه', f.target], ['کسری از هدف', f.shortfall]].map(([k, v]) => [h('dt', null, k), h('dd', { class: 'num' }, fnN(v))])))))),
    h('section', { class: 'card' }, h('div', { class: 'card-h' }, h('h2', null, 'طلب‌ها'), h('a', { class: 'btn ghost sm fn-noprint', href: '#/receivables' }, 'همه')),
      h('div', { class: 'fn-kpis' }, fnKpi('جمع طلب (امروز)', r.receivables.total), h('div', { class: `fn-kpi${r.receivables.late ? ' bad' : ''}` }, h('span', null, 'عقب‌افتاده'), h('b', { class: 'num' }, fa(r.receivables.late))))),
    h('section', { class: 'card' }, h('div', { class: 'card-h' }, h('h2', null, 'کارشناس‌ها')),
      table(['کارشناس', 'سهم این ماه', 'پرداخت این ماه', 'ماندهٔ کل'], r.experts.map((x) => h('tr', null, h('td', null, x.name), h('td', { class: 'num' }, fnN(x.earned)), h('td', { class: 'num' }, fnN(x.paid)), h('td', { class: 'num' }, fnN(x.balance)))))),
    r.sources.length ? h('section', { class: 'card' }, h('div', { class: 'card-h' }, h('h2', null, 'منبع‌های لید')),
      h('p', { class: 'muted' }, 'سهم منبع = درصد منبع × درآمد خدمات غیر از کارنامه، با همان زمان‌بندی سهم کارشناس؛ از سود کم می‌شود. «پرداخت» با ردیف «پرداخت به منبع» در دفتر ثبت می‌شود.'),
      table(['منبع', 'سهم این ماه', 'پرداخت این ماه', 'ماندهٔ کل', ''], r.sources.map((x) => h('tr', null, h('td', null, x.name, x.deals.length ? h('small', { class: 'muted' }, ` · ${fa(x.deals.length)} معامله`) : null), h('td', { class: 'num' }, fnN(x.earned)), h('td', { class: 'num' }, fnN(x.paid)), h('td', { class: 'num' }, fnN(x.balance)),
        h('td', { class: 'fn-noprint' }, fnCan('finance.edit') ? h('button', { class: 'btn sm', type: 'button', onclick: async () => { try { await fnLists(true); } catch (e) { toast(e.message, 'err'); return; } fnLedgerDialog(null, { type: 'source_payout', sourceId: x.sourceId, amount: Math.max(0, x.balance) }, () => renderFinanceReport(view, params)); } }, 'ثبت پرداخت') : null))))) : null,
    h('section', { class: 'card' }, h('div', { class: 'card-h' }, h('h2', null, 'شریک‌ها')), h('p', { class: 'muted' }, 'آورده و برداشت از ابتدا تا پایان این ماه؛ «طلب شریک» = آورده − برداشت. بازپرداخت خودکار نیست.'),
      table(['شریک', 'آورده', 'برداشت', 'طلب شریک'], r.partners.map((p) => h('tr', null, h('td', null, p.partner), h('td', { class: 'num' }, fnN(p.contributions)), h('td', { class: 'num' }, fnN(p.draws)), h('td', { class: 'num' }, fnN(p.owed)))))),
    h('section', { class: 'card' }, h('div', { class: 'card-h' }, h('h2', null, 'معامله‌های این ماه')),
      table(['لید', 'نوع', 'پول رسیده', 'سهم کارشناس', 'سهم منبع', 'هزینهٔ مستقیم', 'سود'], r.deals.map((d) => h('tr', null, h('td', null, d.leadName), h('td', null, FN_KIND[d.kind] || d.kind), h('td', { class: 'num' }, fnN(d.income)), h('td', { class: 'num' }, fnN(d.expert)), h('td', { class: 'num' }, fnN(d.source)), h('td', { class: 'num' }, fnN(d.cost)), h('td', { class: 'num' }, fnN(d.profit))))))));
}

// ---------- settings: funds and the experts' pcts ----------
async function drawFunds(box) {
  if (!box) return;
  box.replaceChildren(h('div', { class: 'skeleton' }));
  let st;
  try { st = await api('/api/finance/settings'); } catch (e) { if (box.isConnected) box.replaceChildren(h('div', { class: 'empty' }, e.message)); return; }
  if (!box.isConnected) return;
  const funds = st.funds.map((f) => ({ ...f, active: !f.retiredFrom }));
  const list = h('div', { class: 'ld-svc' });
  const total = h('b', { class: 'num' });
  const sum = () => { const t = funds.filter((f) => f.active).reduce((a, f) => a + (Number(L.en(String(f.pct))) || 0), 0); total.textContent = `${fa(t)}٪`; total.className = `num ${Math.abs(t - 100) < 0.001 ? 'good' : 'bad'}`; };
  const draw = () => {
    list.replaceChildren(...funds.map((f, i) => h('div', { class: 'crm-row price-row' },
      h('input', { value: f.name, placeholder: 'نام صندوق', 'aria-label': 'نام', oninput: (e) => { f.name = e.target.value; } }),
      h('input', { value: f.pct, dir: 'ltr', inputmode: 'decimal', style: 'width:70px', 'aria-label': 'درصد', oninput: (e) => { f.pct = e.target.value; sum(); } }), h('span', null, '٪'),
      moneyInput({ value: f.target || '', style: 'width:130px', placeholder: 'هدف ماهانه (تومان)', 'aria-label': 'هدف ماهانه' }, (d) => { f.target = d; }),
      h('input', { value: f.partner || '', placeholder: 'نام شریک (اگر صندوق شخصی است)', style: 'width:170px', 'aria-label': 'شریک', oninput: (e) => { f.partner = e.target.value; } }),
      h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: f.active || null, onchange: (e) => { f.active = e.target.checked; sum(); } }), 'فعال'),
      f.id ? null : h('button', { class: 'btn ghost sm', type: 'button', 'aria-label': 'حذف', onclick: () => { funds.splice(i, 1); draw(); } }, icon('x', 'sm')))));
    sum();
  };
  draw();
  const expRows = st.experts.filter((u) => u.active).map((u) => {
    const inp = h('input', { value: u.pct, dir: 'ltr', inputmode: 'decimal', style: 'width:70px', 'aria-label': `درصد ${u.name}` });
    return h('div', { class: 'crm-row' }, h('span', { style: 'min-width:140px' }, `${u.name} (${u.username})`), inp, h('span', null, '٪'),
      h('button', { class: 'btn sm', type: 'button', onclick: async () => { try { await api('/api/finance/settings', { method: 'POST', body: { expert: { userId: u.id, pct: L.en(inp.value) } } }); toast(`از ${fnMonthFa(st.month)} ذخیره شد.`); } catch (e) { toast(e.message, 'err'); } } }, 'ذخیره'),
      u.hist.length > 1 ? h('small', { class: 'muted' }, u.hist.map((x) => `${fnMonthFa(x.from)}: ${fa(x.pct)}٪`).join(' · ')) : null);
  });
  box.replaceChildren(
    h('section', { class: 'card' }, h('div', { class: 'card-h' }, h('h2', null, 'صندوق‌ها'), h('span', null, 'جمع فعال‌ها: ', total)),
      h('p', { class: 'muted' }, `سود هر معامله به این درصدها بین صندوق‌ها تقسیم می‌شود. تغییر درصد از همین ماه (${fnMonthFa(st.month)}) حساب می‌شود و ماه‌های گذشته دوباره حساب نمی‌شوند. صندوق غیرفعال از همین ماه کنار می‌رود و درصدش به نسبت بین بقیه پخش می‌شود. جمع درصد صندوق‌های فعال باید ۱۰۰ باشد.`),
      list,
      h('div', { class: 'card-actions' },
        h('button', { class: 'btn sm', type: 'button', onclick: () => { funds.push({ name: '', pct: 0, target: 0, partner: '', active: true }); draw(); } }, icon('plus', 'sm'), 'صندوق تازه'),
        h('button', { class: 'btn primary sm', type: 'button', onclick: async () => {
          try { await api('/api/finance/settings', { method: 'POST', body: { funds: funds.map((f) => ({ id: f.id, name: f.name, pct: L.en(String(f.pct)), target: f.target, partner: f.partner, active: f.active })) } }); toast('ذخیره شد.'); drawFunds(box); } catch (e) { toast(e.message, 'err'); }
        } }, 'ذخیره'))),
    h('section', { class: 'card' }, h('div', { class: 'card-h' }, h('h2', null, 'درصد کارشناس‌ها')),
      h('p', { class: 'muted' }, 'سهم کارشناس = این درصد × درآمد خدمات غیر از کارنامه (K1). درصد از همین ماه حساب می‌شود؛ معامله با درصد ماه مبایعه‌نامه‌اش حساب می‌شود.'),
      expRows));
}

// ---------- settings: the external lead sources (name, phone, pct from a month, active) ----------
async function drawSources(box) {
  if (!box) return;
  box.replaceChildren(h('div', { class: 'skeleton' }));
  let st;
  try { st = await api('/api/finance/sources'); } catch (e) { if (box.isConnected) box.replaceChildren(h('div', { class: 'empty' }, e.message)); return; }
  if (!box.isConnected) return;
  const list = st.sources.map((x) => ({ ...x }));
  const rows = h('div', { class: 'ld-svc' });
  const draw = () => rows.replaceChildren(...list.map((x, i) => h('div', { class: 'crm-row price-row' },
    h('input', { value: x.name, placeholder: 'نام منبع', 'aria-label': 'نام', oninput: (e) => { x.name = e.target.value; } }),
    h('input', { value: x.phone || '', dir: 'ltr', inputmode: 'tel', placeholder: 'شماره (اختیاری)', style: 'width:130px', 'aria-label': 'شماره', oninput: (e) => { x.phone = e.target.value; } }),
    h('input', { value: x.pct, dir: 'ltr', inputmode: 'decimal', style: 'width:70px', 'aria-label': 'درصد', oninput: (e) => { x.pct = e.target.value; } }), h('span', null, '٪'),
    h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: x.active || null, onchange: (e) => { x.active = e.target.checked; } }), 'فعال'),
    x.id ? (x.hist && x.hist.length > 1 ? h('small', { class: 'muted' }, x.hist.map((z) => `${fnMonthFa(z.from)}: ${fa(z.pct)}٪`).join(' · ')) : null) : h('button', { class: 'btn ghost sm', type: 'button', 'aria-label': 'حذف', onclick: () => { list.splice(i, 1); draw(); } }, icon('x', 'sm')))));
  draw();
  box.replaceChildren(h('section', { class: 'card' }, h('div', { class: 'card-h' }, h('h2', null, 'منبع‌های لید (سهم درصدی)')),
    h('p', { class: 'muted' }, `هر لید می‌تواند یک منبع بیرونی داشته باشد. در هر معاملهٔ آن لید، منبع «درصد × درآمد خدمات غیر از کارنامه» می‌گیرد (همان زمان‌بندی و قاعدهٔ سهم کارشناس) و از سود کم می‌شود. درصد پیش‌فرض ۰ است. تغییر درصد از همین ماه (${fnMonthFa(st.month)}) حساب می‌شود و ماه‌های گذشته عوض نمی‌شوند. پرداخت به منبع را در «دفتر» با نوع «پرداخت به منبع» ثبت کنید.`),
    rows,
    h('div', { class: 'card-actions' },
      h('button', { class: 'btn sm', type: 'button', onclick: () => { list.push({ name: '', phone: '', pct: 0, active: true }); draw(); } }, icon('plus', 'sm'), 'منبع تازه'),
      h('button', { class: 'btn primary sm', type: 'button', onclick: async () => {
        try { await api('/api/finance/sources', { method: 'POST', body: { sources: list.map((x) => ({ id: x.id, name: x.name, phone: x.phone, pct: L.en(String(x.pct)), active: x.active })) } }); toast('ذخیره شد.'); drawSources(box); } catch (e) { toast(e.message, 'err'); }
      } }, 'ذخیره'))));
}

// ---------- the «معامله» part of the lead drawer ----------
function ldTradeBlock(l) {
  if (!fnCan('finance.view') || !['buyer', 'trade', undefined].includes(l.type)) return null;
  const box = h('section', { class: 'ld-pay ld-trade' }, h('h3', { class: 'd-h' }, 'معامله'), h('div', { class: 'skeleton' }));
  (async () => {
    let r;
    try { r = await api(`/api/finance/lead/${encodeURIComponent(l.id)}`); } catch (e) { if (box.isConnected) box.lastChild.replaceWith(h('p', { class: 'muted' }, e.message)); return; }
    if (!box.isConnected) return;
    const t = r.trade; const rc = r.receivable; const d = r.deal;
    const edit = fnCan('finance.edit') && !ldRO();
    const kids = [h('h3', { class: 'd-h' }, 'معامله')];
    kids.push(h('div', { class: 'ld-svc' }, r.billed.lines.map((x) => h('div', { class: 'crm-row' }, h('span', null, `${x.code} · ${x.title}${x.passThrough ? ' (کارنامه، بدون سهم کارشناس)' : ''}`), h('b', { class: 'num' }, fnT(x.amount)))),
      h('div', { class: 'crm-row' }, h('span', null, 'جمع صورت‌حساب'), h('b', { class: 'num' }, fnT(r.billed.billed)))));
    if (rc) kids.push(h('div', { class: `ld-refund${rc.late ? ' bad' : ''}` }, h('span', null, rc.late ? 'طلب (عقب‌افتاده)' : 'طلب'), h('b', null, fnT(rc.remaining))));
    if (d.kind) kids.push(h('small', { class: 'muted' }, `پول رسیده تا امروز: درآمد ${fnT(d.events.reduce((a, e) => a + e.income, 0))} · سهم کارشناس کل ${fnT(d.expert)} · هزینهٔ مستقیم ${fnT(d.cost)} · سود ${fnT(d.profit)}`));
    if (edit) {
      const fp = moneyInput({ value: t.finalPrice || '', placeholder: 'تومان' });
      const ra = moneyInput({ value: t.reducedAmount || '', placeholder: 'تومان' });
      const sd = fnDateField(t.saleDate || '', { placeholder: 'خالی = امروز', empty: true });
      const costs = (t.directCosts || []).map((c) => ({ ...c }));
      const split = Array.isArray(t.expertSplit) ? t.expertSplit.map((s) => ({ ...s })) : [];
      const costBox = h('div', { class: 'ld-svc' });
      const drawCosts = () => costBox.replaceChildren(...costs.map((c, i) => h('div', { class: 'crm-row' },
        h('input', { value: c.title || '', placeholder: 'شرح هزینه', oninput: (e) => { c.title = e.target.value; } }),
        moneyInput({ style: 'width:120px', value: c.amount || '', placeholder: 'تومان' }, (d) => { c.amount = d; }),
        h('button', { class: 'btn ghost sm', type: 'button', 'aria-label': 'حذف', onclick: () => { costs.splice(i, 1); drawCosts(); } }, icon('x', 'sm')))),
        h('button', { class: 'btn ghost sm', type: 'button', onclick: () => { costs.push({ title: '', amount: '' }); drawCosts(); } }, icon('plus', 'sm'), 'هزینهٔ مستقیم'));
      drawCosts();
      const splitBox = h('div', { class: 'ld-svc' });
      const drawSplit = () => {
        const users = FN.users || [];
        splitBox.replaceChildren(...split.map((s, i) => h('div', { class: 'crm-row' },
          h('select', { onchange: (e) => { s.userId = e.target.value; } }, users.map((u) => h('option', { value: u.id, selected: u.id === s.userId || null }, u.name))),
          h('input', { dir: 'ltr', inputmode: 'decimal', style: 'width:70px', value: s.pct || '', oninput: (e) => { s.pct = L.en(e.target.value); } }), h('span', null, '٪'),
          h('button', { class: 'btn ghost sm', type: 'button', 'aria-label': 'حذف', onclick: () => { split.splice(i, 1); drawSplit(); } }, icon('x', 'sm')))),
          h('button', { class: 'btn ghost sm', type: 'button', onclick: async () => { await fnLists().catch(() => {}); split.push({ userId: (FN.users[0] || {}).id || '', pct: split.length ? 0 : 100 }); drawSplit(); } }, icon('plus', 'sm'), split.length ? 'کارشناس دیگر' : 'تقسیم دستی سهم کارشناس'));
      };
      if (split.length) fnLists().then(drawSplit).catch(drawSplit); else drawSplit();
      const f = (label, el) => h('label', { class: 'field' }, h('span', null, label), el);
      kids.push(h('div', { class: 'ld-eg' }, f('قیمت نهایی معامله', fp), f('مبلغ کاهش‌یافته (برای خدمت درصدی از تخفیف)', ra), f('تاریخ مبایعه‌نامه', sd.el)),
        h('small', { class: 'muted' }, 'هزینه‌های مستقیم (جز کارشناسی که خودش ثبت شده):'), costBox,
        h('small', { class: 'muted' }, `سهم کارشناس پیش‌فرض: مسئول لید (${l.assignedToName || '—'}). تقسیم دستی جمعش ۱۰۰ باشد.`), splitBox,
        h('div', { class: 'ld-payact-row' },
          h('button', { class: 'btn primary sm', type: 'button', onclick: async () => {
            if (sd.check()) return;
            const body = { finalPrice: moneyDigits(fp.value), reducedAmount: moneyDigits(ra.value), saleDate: sd.input.value, directCosts: costs, expertSplit: split };
            if (await ldPayPost(l, '/trade', body, 'معامله ذخیره شد')) fnRecvBadge();
          } }, 'ذخیرهٔ معامله'),
          rc && t.finalPrice && l.stage !== 'settled' ? h('button', { class: 'btn sm', type: 'button', onclick: async () => {
            if (rc.remaining > 0 && !confirm(`هنوز ${fnT(rc.remaining)} طلب مانده. «تسویهٔ دستی» شود؟ (مانده دیگر طلب حساب نمی‌شود)`)) return;
            if (await ldPayPost(l, '/settle', { manual: rc.remaining > 0 }, 'تسویه شد')) fnRecvBadge();
          } }, rc.remaining > 0 ? 'تسویهٔ دستی' : 'تسویه شد') : null));
    } else if (t.finalPrice) {
      kids.push(h('small', { class: 'muted' }, `قیمت نهایی ${fnT(t.finalPrice)}${t.saleDate ? ` · مبایعه‌نامه ${faDigits(t.saleDate)}` : ''}`));
    }
    box.replaceChildren(...kids);
  })();
  return box;
}

// ---------- manager dashboard cards (dash.manager; the numbers come from /api/dashboard/manager) ----------
const FN_DASH = { at: 0, busy: false, data: null };
async function mountManagerCards(view) {
  if (!view || !App.host || !App.perms || !can('dash.manager')) return;
  const page = view.firstElementChild;
  if (!page) return;
  let box = page.querySelector('#mgrCards');
  if (!box) { box = h('div', { id: 'mgrCards', class: 'dash-grid' }); page.insertBefore(box, page.children[1] || null); }
  const draw = () => {
    const d = FN_DASH.data;
    if (!box.isConnected || !d) return;
    // a card opens the page it summarizes; a page the user may not open is not a link
    const tile = (label, value, sub, href, perm, cls) => h(href && (!perm || can(perm)) ? 'a' : 'div', { class: `fn-kpi fn-tile${cls ? ` ${cls}` : ''}`, href: href && (!perm || can(perm)) ? href : null },
      h('span', null, label), h('b', { class: 'num' }, value), sub ? h('small', { class: 'muted' }, sub) : null);
    const rows = d.experts.slice().sort((a, b) => b.leads - a.leads);
    box.replaceChildren(h('section', { class: 'card dash-card', 'data-card': 'manager' },
      h('div', { class: 'card-h' }, h('h2', null, 'مدیریت'), h('small', { class: 'muted' }, fnMonthFa(d.month))),
      h('div', { class: 'fn-kpis' },
        tile('درآمد کارمزد این ماه', fnT(d.income), 'پول رسیدهٔ معامله‌ها', '#/finance-report', 'finance.view'),
        tile('معامله‌های باز', fa(d.openDeals), 'مبایعه‌نامه شده، هنوز تسویه نه', '#/receivables', 'finance.view'),
        tile('بازدید امروز', fa(d.visitsToday), 'برنامه‌ریزی‌شده', '#/visits', 'leads.view'),
        tile('طلب عقب‌افتاده', fnT(d.lateReceivables.total), `${fa(d.lateReceivables.count)} مورد`, '#/receivables', 'finance.view', d.lateReceivables.count ? 'bad' : '')),
      d.sellMatch ? h('div', { class: 'fn-kpis' },
        tile('پیشنهاد ماشین امروز', fa(d.sellMatch.newToday), 'جور شدن فروشنده با خریدار', '#/leads?tab=inventory', 'leads.view'),
        tile('پیشنهادشده به خریدار', fa(d.sellMatch.offeredToday), `${fa(d.sellMatch.unseen)} مورد هنوز تازه`, '#/leads?tab=inventory', 'leads.view'),
        tile('بازدید از روی پیشنهاد', fa(d.sellMatch.visitsToday), 'امروز ثبت شد', '#/visits', 'leads.view')) : null,
      rows.length ? h('div', { class: 'tablewrap' }, h('table', { class: 'fn-tb' }, h('thead', null, h('tr', null, ['کارشناس', 'لید تازهٔ این ماه', 'به معامله رسید', 'تبدیل', 'تماس امروز'].map((x) => h('th', null, x)))),
        h('tbody', null, rows.map((x) => h('tr', null, h('td', null, x.name), h('td', { class: 'num' }, fa(x.leads)), h('td', { class: 'num' }, fa(x.deals)), h('td', { class: 'num' }, `${fa(x.percent)}٪`), h('td', { class: 'num' }, fa(x.calls))))))) : null));
  };
  draw();
  if (!FN_DASH.busy && Date.now() - FN_DASH.at > 30000) {
    FN_DASH.busy = true;
    try { FN_DASH.data = await api('/api/dashboard/manager'); FN_DASH.at = Date.now(); } catch (_) { /* the other cards stay */ } finally { FN_DASH.busy = false; }
    draw();
  }
}

// ---------- «حساب من»: the signed-in user's own statement (the address has no user id) ----------
async function renderMyAccount(view, params) {
  if (!view) return;
  view.replaceChildren(h('div', { class: 'page' }, h('div', { class: 'skeleton' })));
  const month = (params && params.get('month')) || '';
  let r;
  try { r = await api(`/api/finance/mine${month ? `?month=${encodeURIComponent(month)}` : ''}`); } catch (e) { if (view.isConnected) view.replaceChildren(h('div', { class: 'page' }, h('div', { class: 'empty' }, e.message))); return; }
  if (!view.isConnected) return;
  const go = (m) => { location.hash = `#/my-account?month=${m}`; };
  view.replaceChildren(h('div', { class: 'page fn-page' },
    pageHead('حساب من', `صورت‌حساب ${r.name}: لیدها، معامله‌ها، درآمد کارمزد و سهم شما. فقط خود شما این صفحه را می‌بینید.`, [fnMonthPicker(r.months, r.month, go)]),
    h('section', { class: 'card' }, h('div', { class: 'card-h' }, h('h2', null, `لیدهای من`)),
      h('div', { class: 'fn-kpis' }, h('div', { class: 'fn-kpi' }, h('span', null, 'همهٔ لیدها'), h('b', { class: 'num' }, fa(r.leads.total))), h('div', { class: 'fn-kpi' }, h('span', null, 'باز'), h('b', { class: 'num' }, fa(r.leads.open))),
        h('div', { class: 'fn-kpi' }, h('span', null, `تازه در ${fnMonthFa(r.month)}`), h('b', { class: 'num' }, fa(r.leads.new))), h('div', { class: 'fn-kpi' }, h('span', null, 'معامله‌های این ماه'), h('b', { class: 'num' }, fa(r.dealsCount))))),
    h('section', { class: 'card' }, h('div', { class: 'card-h' }, h('h2', null, 'سهم من'), h('small', { class: 'muted' }, `درصد شما از ${fnMonthFa(r.month)}: ${fa(r.pct)}٪`)),
      h('div', { class: 'fn-kpis' }, fnKpi('درآمد کارمزد معامله‌ها', r.feeIncome), fnKpi('سهم این ماه', r.earned), fnKpi('پرداخت‌شده این ماه', r.paid), fnKpi('پرداخت‌نشده (مانده)', r.balance, r.balance > 0 ? 'warn' : '')),
      r.pctHistory.length ? h('small', { class: 'muted' }, 'درصد شما در هر ماه: ' + r.pctHistory.map((x) => `${fnMonthFa(x.from)}: ${fa(x.pct)}٪`).join(' · ')) : null),
    h('section', { class: 'card' }, h('div', { class: 'card-h' }, h('h2', null, 'معامله‌های این ماه')),
      r.deals.length ? h('ul', { class: 'fn-list' }, r.deals.map((d) => h('li', { class: 'fn-row' }, h('div', { class: 'fn-main' }, h('b', null, d.leadName), h('small', { class: 'muted' }, `${faDigits(d.date)} · پول رسیده ${fnT(d.income)}`)), h('div', { class: 'fn-nums' }, h('b', null, fnT(d.share)))))) : h('p', { class: 'muted' }, 'این ماه معامله‌ای نبود.')),
    h('section', { class: 'card' }, h('div', { class: 'card-h' }, h('h2', null, 'پرداخت‌ها به من')),
      r.payouts.length ? h('ul', { class: 'fn-list' }, r.payouts.map((p) => h('li', { class: 'fn-row' }, h('div', { class: 'fn-main' }, h('b', null, faDigits(p.date)), p.desc ? h('small', { class: 'muted' }, p.desc) : null), h('div', { class: 'fn-nums' }, h('b', null, fnT(p.amount)))))) : h('p', { class: 'muted' }, 'هنوز پرداختی ثبت نشده.'))));
}
