/*
 * «مسیر و مالی» tab of the case page (#/cases/:id): the track of every candidate ad, the purchase steps (deposit paid, bought) and the case's own
 * money ledger (GET /api/cases/{id}/money, POST /ledger, /ledger/{entry}, /ledger-start, /service-kept, /refund). Only draws what the server says:
 * the rules (income, shares, 1.5% commission, refund limits) live in host/lib/casemoney.php. The ledger is OFF by default; only the owner starts it.
 */
'use strict';

const CM = { money: null, busy: false };
const CM_STEPS = [['visited', 'بازدید'], ['proposed', 'به مشتری'], ['approved', 'تأیید مشتری'], ['inspection_booked', 'کارشناسی رزرو'], ['inspection_done', 'کارشناسی انجام'], ['deposit_paid', 'بیعانهٔ خرید'], ['bought', 'خریده شد']];
const CM_IN = ['service_deposit_in', 'expert_fee_in', 'purchase_deposit_in', 'commission_in', 'manual'];
const CM_OUT = ['expert_fee_out', 'purchase_deposit_out', 'refund_out'];
const cmT = (n) => `${formatPrice(Math.round(n || 0))} تومان`;
const cmDigits = (el) => Number((typeof moneyDigits === 'function' ? moneyDigits(el.value) : String(el.value).replace(/\D/g, '')) || 0);
const cmField = (t, el) => h('label', { class: 'field' }, h('span', null, t), el);

async function cmLoad() {
  CM.money = await api(`/api/cases/${CW.id}/money`);
  return CM.money;
}
async function cmPost(path, body) {
  const r = await api(`/api/cases/${CW.id}/${path}`, { method: 'POST', body });
  CM.money = { ...CM.money, ...r };
  return r;
}
const cmRedraw = () => { if (CW.tab === 'track') cwTab('track'); if (typeof CW.onMoney === 'function') CW.onMoney(); if (typeof cwNextFill === 'function') cwNextFill(); };

/** which step comes next for an ad (the first one it does not have, in the order the work goes) */
function cmNext(tr) {
  const order = ['proposed', 'approved', 'visited', 'inspection_booked', 'inspection_done', 'deposit_paid', 'bought'];
  return order.find((k) => !tr[k]) || null;
}

/** THE next step of one ad: the same label and the same action on the options tab and on «مسیر و مالی». null when nothing is left or it cannot be done. */
const CM_LABELS = { proposed: 'ثبت «به مشتری نشان داده شد»', approved: 'ثبت تأیید مشتری', visited: 'ثبت «بازدید شد»', inspection_booked: 'ثبت رزرو کارشناسی', inspection_done: 'ثبت نتیجهٔ کارشناسی', deposit_paid: 'ثبت «بیعانهٔ خرید پرداخت شد»', bought: 'ثبت «خریده شد»' };
function cmStepAction(it) {
  const s = it.s || {}; const tr = s.track || {};
  if (CW.ro || it.gone || s.state === 'rejected') return null;
  const next = cmNext(tr);
  if (!next) return null;
  const boughtElse = CW.items.some((o) => o.token !== it.token && o.s && o.s.track && o.s.track.bought && o.s.state !== 'rejected');
  const vs = next === 'visited' && typeof cwVisit === 'function' ? cwVisit(it) : null;
  const booked = vs && vs.kind === 'booked';
  const run = () => {
    if (next === 'inspection_done') { const l = typeof ldLead === 'function' ? ldLead(CW.c.leadId) : null; if (l) ldInspectDialog(l, { carTitle: it.p.title || '', carUrl: it.p.url || '', adToken: it.token, ...cwInspectHook(it.token) }); else toast('لید این پرونده بارگذاری نشد.', 'err'); return; }
    if (next === 'bought') { if (boughtElse) { toast('این پرونده قبلاً یک آگهی «خریده‌شده» دارد؛ هر پرونده فقط یکی.', 'err'); return; } cmPriceDialog(it); return; }
    if (booked) { vsResultDialog(vs.v, { onDone: (res) => cwApi(it.token, { step: 'visited' }).then(() => (res === 'rejected' ? cwApi(it.token, { state: 'rejected', reason: 'سایر' }) : null)).then(() => vsLoad()).then(cwDraw).catch((ex) => toast(ex.message, 'err')) }); return; }
    cmStep(it, next);
  };
  return { key: next, label: booked ? 'ثبت نتیجهٔ بازدید' : CM_LABELS[next], run };
}

function cmPriceDialog(it) {
  const price = moneyField({ car: true, store: 'toman', value: it.p.price ? String(it.p.price) : '', placeholder: 'قیمت توافقی' });
  const err = h('p', { class: 'form-error', role: 'alert' });
  const hint = h('p', { class: 'muted' }, `کارمزد ۱٫۵٪ از همین قیمت محاسبه می‌شود و برای تأیید مالک به دفتر می‌رود.`);
  openDialog(`خریده شد: «${it.p.title || 'آگهی'}»`, dsDialogBody([dsSection('قیمت توافقی', [dsWide(cmField('قیمت توافقی (میلیون تومان)', price)), dsWide(hint)])], err), (close) => [
    h('button', { class: 'btn', type: 'button', onclick: close }, 'انصراف'),
    h('button', { class: 'btn primary', type: 'button', onclick: async (e) => {
      const v = cmDigits(price);
      if (!v) { err.textContent = 'قیمت توافقی را بنویسید.'; return; }
      e.currentTarget.disabled = true;
      try { await cwApi(it.token, { step: 'bought', price: v }); close(); toast('ثبت شد'); await cmLoad(); cwDraw(); cmRedraw(); } catch (ex) { err.textContent = ex.message; e.currentTarget.disabled = false; }
    } }, 'ثبت خرید')]);
}

async function cmStep(it, k, extra) {
  try { await cwApi(it.token, { step: k, ...(extra || {}) }); toast('ثبت شد'); cwDraw(); cmRedraw(); } catch (ex) { toast(ex.message, 'err'); }
}

function cmCand(it) {
  const s = it.s || {}; const tr = s.track || {};
  const next = cmNext(tr);
  const boughtElse = CW.items.some((o) => o.token !== it.token && o.s && o.s.track && o.s.track.bought && o.s.state !== 'rejected');
  const cur = CM_STEPS.findIndex(([k]) => k === next);
  const track = h('div', { class: 'cwm-track' }, CM_STEPS.map(([k, t], i) => h('div', { class: `cwm-st${tr[k] ? ' done' : i === cur ? ' now' : ''}` }, t)));
  const act = h('div', { class: 'cw-act' });
  if (!CW.ro && !it.gone && s.state !== 'rejected' && next) {
    const sa = cmStepAction(it);
    if (sa) act.append(h('button', { class: 'btn sm primary', type: 'button', onclick: sa.run }, sa.label));
  }
  if (!CW.ro && tr.deposit_paid && CM.money && CM.money.ledgerOn) act.append(h('button', { class: 'btn sm', type: 'button', onclick: () => cmEntryDialog({ cand: it.token, kind: 'purchase_deposit_in' }) }, 'ثبت بیعانهٔ خرید در دفتر'));
  const last = CM_STEPS.slice().reverse().find(([k]) => tr[k]);
  if (!CW.ro && last && s.state !== 'rejected') act.append(h('button', { class: 'btn sm ghost', type: 'button', onclick: () => cmStep(it, last[0], { undo: true }) }, `برگرداندن «${last[1]}»`));
  const price = tr.bought && tr.bought.price ? h('div', { class: 'muted' }, `قیمت توافقی ${cmT(tr.bought.price)} · کارمزد ${cmT(Math.round(tr.bought.price * 0.015))}`) : null;
  return h('div', { class: 'cwm-cand' }, h('div', { class: 'hd' }, h('b', null, `${it.p.title || 'آگهی'}${it.p.price ? ` · ${cwMil(it.p.price)}` : ''}`),
    tr.bought ? h('span', { class: 'pill p-ok' }, 'خریده شد') : tr.deposit_paid ? h('span', { class: 'pill p-wa' }, 'بیعانه پرداخت شد') : null),
    track, price, act.children.length ? act : null);
}

function cmKpis(m) {
  const s = m.summary;
  // the same three words everywhere: «امانی» (held for the customer), «درآمد» (ours), «منتظر تأیید»; a zero row is not shown
  const k = (t, v, hl) => h('div', { class: `cwm-k${hl ? ' hl' : ''}` }, h('small', null, t), h('b', { class: 'num', title: v }, v));
  return h('div', { class: 'cwm-kpi' }, s.in ? k('ورودی تأییدشده', cmT(s.in)) : null, s.out ? k('خروجی', cmT(s.out)) : null, k('امانی', cmT(s.held), true), s.pending ? k('منتظر تأیید', `${fa(s.pending)} ردیف`) : null, s.income ? k('درآمد', cmT(s.income)) : null);
}

function cmEntry(m, e) {
  const label = (m.kinds || {})[e.kind] || e.kind;
  const out = CM_OUT.includes(e.kind); const neutral = e.kind === 'service_deposit_kept';
  const cand = e.cand ? (CW.items.find((x) => x.token === e.cand) || {}).p : null;
  const st = e.status === 'pending' ? h('span', { class: 'pill p-inf' }, 'منتظر تأیید') : e.status === 'rejected' ? h('span', { class: 'pill p-er' }, 'ردشده') : h('span', { class: 'pill p-ok' }, 'تأییدشده');
  const btns = e.status === 'pending' && can('leads.pay_confirm') ? h('div', { class: 'cw-act' },
    h('button', { class: 'btn sm primary', type: 'button', onclick: () => cmDecide(e, 'confirm') }, 'تأیید'),
    h('button', { class: 'btn sm', type: 'button', onclick: () => cmConfirmDialog(e) }, 'ویرایش و تأیید'),
    h('button', { class: 'btn sm ghost', type: 'button', onclick: () => cmDecide(e, 'reject') }, 'رد')) : null;
  return h('li', null, h('span', { class: 'dot', style: `background:var(--${neutral ? 'pu' : out ? 'er' : e.status === 'pending' ? 'due' : 'ok'}-bar)` }),
    h('div', null, h('div', { class: 't' }, label, ' ', st), h('div', { class: 'd' }, [e.date, { card: 'کارت', cash: 'نقد', gateway: 'درگاه' }[e.method], cand && cand.title, e.note, e.by ? `ثبت: ${e.by}` : ''].filter(Boolean).join(' · ')), btns),
    h('div', { class: `a ${neutral ? '' : out ? 'out' : 'in'} num` }, neutral ? '↻ ' : h('span', { class: 'sg' }, out ? '−' : '+'), ` ${fa(e.amount)}`));
}

async function cmDecide(e, action, extra) {
  try { await cmPost(`ledger/${e.id}`, { action, ...(extra || {}) }); toast(action === 'confirm' ? 'تأیید شد' : 'رد شد'); cmRedraw(); } catch (ex) { toast(ex.message, 'err'); }
}
function cmConfirmDialog(e) {
  const amount = moneyField({ store: 'toman', value: String(e.amount) });
  const date = fnDateField(e.date, { min: null });
  const method = h('select', null, [['card', 'کارت'], ['cash', 'نقد'], ['gateway', 'درگاه']].map(([k, t]) => h('option', { value: k, selected: e.method === k || null }, t)));
  const err = h('p', { class: 'form-error', role: 'alert' });
  openDialog('ویرایش و تأیید ردیف', dsDialogBody([dsSection('ردیف', [dsWide(cmField('مبلغ (میلیون تومان)', amount)), cmField('تاریخ', date.el), cmField('روش', method)])], err), (close) => [
    h('button', { class: 'btn', type: 'button', onclick: close }, 'انصراف'),
    h('button', { class: 'btn primary', type: 'button', onclick: async () => {
      if (date.check()) return;
      try { await cmPost(`ledger/${e.id}`, { action: 'confirm', amount: cmDigits(amount), date: date.input.value, method: method.value }); close(); toast('تأیید شد'); cmRedraw(); } catch (ex) { err.textContent = ex.message; }
    } }, 'تأیید')]);
}

function cmEntryDialog(pre) {
  const m = CM.money; pre = pre || {};
  const kinds = (m.recordable || []).filter((k) => !CM_IN.includes(k) || true);
  const kind = h('select', null, kinds.map((k) => h('option', { value: k, selected: pre.kind === k || null }, m.kinds[k] || k)));
  const amount = moneyField({ store: 'toman', value: '', placeholder: 'مبلغ' });
  const date = fnDateField('', { placeholder: 'خالی = امروز', empty: true, min: null });
  const method = h('select', null, [['card', 'کارت'], ['cash', 'نقد'], ['gateway', 'درگاه']].map(([k, t]) => h('option', { value: k }, t)));
  const cand = h('select', null, h('option', { value: '' }, '— بدون آگهی —'), CW.items.filter((it) => !it.gone && !(it.s && it.s.state === 'rejected')).map((it) => h('option', { value: it.token, selected: pre.cand === it.token || null }, it.p.title || it.token)));
  const note = h('textarea', { rows: 2, maxlength: 300, placeholder: 'یادداشت' });
  const err = h('p', { class: 'form-error', role: 'alert' });
  openDialog('ثبت ردیف مالی', dsDialogBody([dsSection('ردیف', [cmField('نوع', kind), cmField('آگهی', cand), dsWide(cmField('مبلغ (میلیون تومان)', amount)), cmField('تاریخ', date.el), cmField('روش', method), dsWide(cmField('یادداشت', note))])], err), (close) => [
    h('button', { class: 'btn', type: 'button', onclick: close }, 'انصراف'),
    h('button', { class: 'btn primary', type: 'button', onclick: async (e) => {
      const v = cmDigits(amount);
      if (!v) { err.textContent = 'مبلغ را بنویسید.'; return; }
      if (date.check()) return;
      e.currentTarget.disabled = true;
      try { await cmPost('ledger', { kind: kind.value, amount: v, date: date.input.value, method: method.value, cand: cand.value, note: note.value }); close(); toast('ثبت شد؛ منتظر تأیید است'); cmRedraw(); } catch (ex) { err.textContent = ex.message; e.currentTarget.disabled = false; }
    } }, 'ثبت')]);
}

function cmRefundDialog() {
  const held = CM.money.summary.heldService;
  const amount = moneyField({ store: 'toman', value: String(held), placeholder: 'مبلغ' });
  const reason = h('textarea', { rows: 3, maxlength: 300, placeholder: 'دلیل بازپرداخت (اجباری)' });
  const method = h('select', null, [['card', 'کارت'], ['cash', 'نقد'], ['gateway', 'درگاه']].map(([k, t]) => h('option', { value: k }, t)));
  const err = h('p', { class: 'form-error', role: 'alert' });
  openDialog('بازپرداخت بیعانهٔ خدمت', dsDialogBody([dsSection('بازپرداخت', [h('p', { class: 'muted' }, `بیعانهٔ خدمتِ نگه‌داشته‌شده: ${cmT(held)}. پیامکی برای مشتری فرستاده نمی‌شود.`), cwInspectionWarn(), dsWide(cmField('مبلغ (میلیون تومان)', amount)), cmField('روش', method), dsWide(cmField('دلیل', reason))])], err), (close) => [
    h('button', { class: 'btn', type: 'button', onclick: close }, 'انصراف'),
    h('button', { class: 'btn primary danger', type: 'button', onclick: async (e) => {
      if (reason.value.trim().length < 3) { err.textContent = 'دلیل بازپرداخت را بنویسید.'; return; }
      e.currentTarget.disabled = true;
      try { await cmPost('refund', { amount: cmDigits(amount), reason: reason.value, method: method.value }); close(); toast('بازپرداخت ثبت شد'); cmRedraw(); } catch (ex) { err.textContent = ex.message; e.currentTarget.disabled = false; }
    } }, 'ثبت بازپرداخت')]);
}

function cmKeptDialog() {
  const m = CM.money; const held = m.summary.heldService;
  const reason = h('select', null, (m.keptReasons || []).map((r) => h('option', { value: r }, r)));
  const amount = moneyField({ store: 'toman', value: String(held) });
  const note = h('textarea', { rows: 2, maxlength: 300, placeholder: 'توضیح کوتاه (اجباری)' });
  const err = h('p', { class: 'form-error', role: 'alert' });
  openDialog('بیعانهٔ خدمت بدون بازپرداخت', dsDialogBody([dsSection('تصمیم مالک', [h('p', { class: 'muted' }, 'این مبلغ همین حالا درآمد می‌شود و سهمی از آن به کارشناس یا منبع نمی‌رسد.'), dsWide(cmField('مبلغ (میلیون تومان)', amount)), dsWide(cmField('دلیل', reason)), dsWide(cmField('توضیح', note))])], err), (close) => [
    h('button', { class: 'btn', type: 'button', onclick: close }, 'انصراف'),
    h('button', { class: 'btn primary', type: 'button', onclick: async (e) => {
      if (!note.value.trim()) { err.textContent = 'یک توضیح کوتاه بنویسید.'; return; }
      e.currentTarget.disabled = true;
      try { await cmPost('service-kept', { amount: cmDigits(amount), reason: reason.value, note: note.value }); close(); toast('ثبت شد'); cmRedraw(); } catch (ex) { err.textContent = ex.message; e.currentTarget.disabled = false; }
    } }, 'ثبت تصمیم')]);
}

/** «پایان پرونده»: the host says exactly what is still missing; when nothing is, the case moves to settled. */
async function cmFinish() {
  try { const r = await api(`/api/cases/${CW.id}/finish`, { method: 'POST', body: {} }); if (CW.c) CW.c.stage = r.case.stage; toast('پرونده تمام شد؛ در «پرونده مشتریان» می‌ماند'); cmRedraw(); } catch (ex) { toast(ex.message, 'err'); }
}

/** «شروع دفتر مالی» (owner): the lead's confirmed prepayments are only OFFERED; each one is imported only if its box is ticked. */
async function cmStartDialog() {
  let pv;
  try { pv = await cmPost('ledger-start', { preview: true }); } catch (ex) { toast(ex.message, 'err'); return; }
  const boxes = (pv.offer || []).map((o) => ({ o, box: h('input', { type: 'checkbox' }) }));
  const err = h('p', { class: 'form-error', role: 'alert' });
  const list = boxes.length ? h('div', { class: 'cwm-offer' }, boxes.map(({ o, box }) => h('label', { class: 'check' }, box, ` ${cmT(o.amount)} · ${o.date || ''} · ${{ card: 'کارت', cash: 'نقد', gateway: 'درگاه' }[o.method] || ''}${o.ref ? ` · ${o.ref}` : ''}`)))
    : h('p', { class: 'muted' }, 'پرداخت تأییدشدهٔ پیش‌پرداختی روی لید نیست.');
  const on = !!pv.ledgerOn;
  openDialog(on ? 'واردکردن پرداخت‌های لید' : 'شروع دفتر مالی پرونده', dsDialogBody([dsSection('پرداخت‌های لید', [h('p', { class: 'muted' }, 'از این لحظه مالی این پرونده فقط در دفتر خودش نگه داشته می‌شود و پرداخت‌های لید در گزارش‌ها دوباره شمرده نمی‌شوند. هر پرداخت را که علامت بزنید، به‌صورت «در انتظار تأیید» وارد دفتر می‌شود؛ بدون علامت چیزی وارد نمی‌شود.'), dsWide(list)])], err), (close) => [
    h('button', { class: 'btn', type: 'button', onclick: close }, 'انصراف'),
    h('button', { class: 'btn primary', type: 'button', onclick: async (e) => {
      e.currentTarget.disabled = true;
      try { await cmPost('ledger-start', { sources: boxes.filter((x) => x.box.checked).map((x) => x.o.source) }); close(); toast(on ? 'وارد شد؛ ردیف‌ها منتظر تأیید هستند' : 'دفتر مالی روشن شد'); cmRedraw(); } catch (ex) { err.textContent = ex.message; e.currentTarget.disabled = false; }
    } }, on ? 'وارد کن' : 'شروع دفتر')]);
}

async function cmPane() {
  const box = h('div', { class: 'cwm' }, h('div', { class: 'skeleton' }));
  try { await cmLoad(); } catch (ex) { return h('div', { class: 'cw-panel' }, h('p', { class: 'muted' }, ex.message)); }
  const m = CM.money;
  const withTrack = CW.items.filter((it) => !it.gone && it.s && it.s.state !== 'rejected' && (it.s.stageIdx || 0) > 0).sort((a, b) => (b.s.stageIdx || 0) - (a.s.stageIdx || 0));
  const cands = h('div', { class: 'cw-panel' }, h('h3', null, 'مسیر آگهی‌ها'),
    withTrack.length ? withTrack.map(cmCand) : h('p', { class: 'muted' }, 'هنوز آگهی‌ای مرحله‌ای نگرفته است. از تب «گزینه‌ها» یکی را به مشتری نشان بده تا مسیرش اینجا بیاید.'),
    h('p', { class: 'muted' }, 'فقط یک آگهی در هر پرونده می‌تواند «خریده شد» شود؛ چند بیعانهٔ خرید برای آگهی‌های مختلف مجاز است.'));
  let money;
  if (!m.ledgerOn) {
    money = h('div', { class: 'cw-panel' }, h('h3', null, 'مالی پرونده'),
      h('p', null, 'دفتر مالی این پرونده روشن نیست؛ مالی‌اش هنوز روی لید است و اینجا فقط نمایش می‌شود.'),
      can('cases.refund') ? h('div', { class: 'cw-act' }, h('button', { class: 'btn primary', type: 'button', onclick: cmStartDialog }, 'شروع دفتر مالی')) : h('p', { class: 'muted' }, 'روشن کردن دفتر فقط با مالک است.'));
  } else {
    const canRec = !CW.ro && can('cases.edit');
    const rows = m.entries || [];
    let offerN = 0;
    if (can('cases.refund')) { try { offerN = ((await cmPost('ledger-start', { preview: true })).offer || []).length; } catch (_) { offerN = 0; } }
    const settled = CW.c && CW.c.stage === 'settled';
    money = h('div', { class: 'cw-panel' }, h('h3', null, 'دفتر پول پرونده'), cmKpis(m),
      rows.length ? h('ul', { class: 'cwm-tl' }, rows.slice().reverse().map((e) => cmEntry(m, e))) : h('p', { class: 'muted' }, 'هنوز ردیفی ثبت نشده است.'),
      h('div', { class: 'cw-act' },
        canRec ? h('button', { class: 'btn primary sm', type: 'button', onclick: () => cmEntryDialog() }, 'ثبت ردیف') : null,
        offerN ? h('button', { class: 'btn sm accent', type: 'button', onclick: cmStartDialog }, `واردکردن پرداخت‌های لید (${offerN})`) : null,
        canRec && !settled ? h('button', { class: 'btn sm', type: 'button', onclick: cmFinish }, 'پایان پرونده') : null,
        can('cases.refund') && m.summary.heldService > 0 ? h('button', { class: 'btn sm', type: 'button', onclick: cmRefundDialog }, 'بازپرداخت') : null,
        can('cases.refund') && m.summary.heldService > 0 ? h('button', { class: 'btn sm', type: 'button', onclick: cmKeptDialog }, 'بدون بازپرداخت (درآمد)') : null),
      h('p', { class: 'muted' }, 'درآمد فقط: کارمزد، بیعانهٔ خدمتِ «بدون بازپرداخت» با تصمیم مالک، حاشیهٔ کارنامه و ردیف دستی. بیعانهٔ خرید هرگز درآمد نیست.'));
  }
  // the money still sits on the lead while the case ledger is off: the trade block (it writes to the lead) lives here, not on the lead card
  const ld = typeof ldLead === 'function' ? ldLead(CW.c.leadId) : null;
  const trade = !m.ledgerOn && typeof ldTradeBlock === 'function' ? ldTradeBlock(ld || { id: CW.c.leadId, type: 'buyer' }) : null;
  box.replaceChildren(cands, money, trade);
  return box;
}

if (typeof module !== 'undefined' && module.exports) module.exports = { cmNext };
