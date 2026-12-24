/*
 * «جستجو و گزینه‌ها» of a case (the tab inside the case drawer, cases-page.js): the customer's wants, the ads that fit
 * (گزینه‌ها), the ones turned down with a reason (رد شده‌ها, restorable) and the case's searches (جستجوها).
 * The matching is NojaLeadMatch.matchCase / splitByState / relaxedCounts, the same code the bot uses; the states live on the host
 * (GET /api/cases/{id}/ads, POST /api/cases/{id}/ad, POST /api/cases/{id}/run-now). Nothing is deleted.
 */
'use strict';

const CO_SHOW = 40;

function coModels() {
  const seen = new Map();
  for (const p of App.marketPosts || []) {
    const m = NojaParser.modelOf(p);
    if (m.key && !seen.has(m.label)) seen.set(m.label, m.key);
    if (seen.size > 600) break;
  }
  return seen;
}

function csOptions(cur, ro, ctl) {
  const M = globalThis.NojaLeadMatch;
  const st = { sec: 'opts', ads: {}, reasons: [], open: null, rejecting: null, more: false, loaded: false };
  const root = h('div', { class: 'co' });
  const lists = h('div', { class: 'co-lists' });
  const want = () => (cur().want || {});
  const call = async (path, body) => api(`/api/cases/${cur().id}/${path}`, body ? { method: 'POST', body } : undefined);
  const setAd = async (token, patch) => {
    try {
      const r = await call('ad', { token, ...patch });
      st.ads[token] = { ...(st.ads[token] || {}), ...r.ad };
    } catch (e) { toast(e.message, 'err'); }
    draw();
  };
  const compute = () => {
    const w = want();
    if (!w.models || !w.models.length) return null;
    const r = M.matchCase(w, App.marketPosts, App.deals, { now: Date.now(), life: App.life });
    if (!r) return null;
    const rej = (App.marketPosts || []).filter((p) => st.ads[p.token] && st.ads[p.token].state === 'rejected');
    return { r, split: M.splitByState(r.items, st.ads, rej), counts: null };
  };

  // ----- the wants (saved by itself) -----
  const wantForm = () => {
    const w = want();
    const models = coModels();
    const dl = h('datalist', { id: 'co-models' }, Array.from(models.keys()).slice(0, 400).map((l) => h('option', { value: l })));
    const push = (patch) => { ctl.later({ want: { ...want(), ...patch } }); };
    const num = (k) => (v) => push({ [k]: Number(v) || 0 });
    const model = h('input', { list: 'co-models', value: (w.models && w.models[0] && w.models[0].label) || '', disabled: ro || null, placeholder: 'مثلاً پژو 206',
      oninput: () => { const l = model.value.trim(); const key = models.get(l); if (key) push({ models: [{ label: l, keys: [key] }] }); } });
    const f = (label, node) => h('label', { class: 'field' }, h('span', null, label), node);
    return h('div', { class: 'co-want' },
      h('div', { class: 'ld-eg' },
        f('مدل', model), dl,
        f('تیپ', h('input', { value: w.trim || '', disabled: ro || null, placeholder: '2', oninput: (e) => push({ trim: e.target.value }) })),
        f('بودجه از', moneyField({ car: true, value: w.priceMin || '', disabled: ro || null }, num('priceMin'))),
        f('بودجه تا', moneyField({ car: true, value: w.priceMax || '', disabled: ro || null }, num('priceMax'))),
        f('سال از (شمسی)', h('input', { dir: 'ltr', inputmode: 'numeric', value: w.minYear || '', disabled: ro || null, oninput: (e) => push({ minYear: Number(e.target.value.replace(/\D/g, '')) || 0 }) })),
        f('کیلومتر تا', unitField({ suffix: 'کیلومتر', value: w.kmMax || '', disabled: ro || null }, num('kmMax'))),
        f('حداکثر قطعهٔ رنگ‌شده', h('input', { dir: 'ltr', inputmode: 'numeric', value: w.maxPaintedPanels == null ? 1 : w.maxPaintedPanels, disabled: ro || null, oninput: (e) => push({ maxPaintedPanels: Number(e.target.value.replace(/\D/g, '')) || 0 }) })),
        f('شهر (خالی: تهران و اطراف)', h('input', { value: w.visitCity || '', disabled: ro || null, oninput: (e) => push({ visitCity: e.target.value }) }))),
      ctl.explicit ? null : h('small', { class: 'sv' }, 'تغییر خودکار ذخیره می‌شود.'));
  };

  // ----- one ad -----
  const checklist = (x) => {
    const s = st.ads[x.token] || {};
    const cl = s.checklist || {};
    const save = () => setAd(x.token, { checklist: collect() });
    const sel = (k, label) => h('label', { class: 'field' }, h('span', null, label),
      h('select', { disabled: ro || null, onchange: (e) => { cl[k] = e.target.value; save(); } },
        [['', 'نامعلوم'], ['ok', 'سالم'], ['bad', 'آسیب']].map(([v, t]) => h('option', { value: v, selected: (cl[k] || '') === v || null }, t))));
    const painted = h('input', { dir: 'ltr', inputmode: 'numeric', value: cl.painted == null ? '' : cl.painted, disabled: ro || null, onchange: () => { cl.painted = Number(painted.value) || 0; save(); } });
    const note = h('textarea', { rows: 2, maxlength: 500, value: cl.note || '', disabled: ro || null, placeholder: 'یادداشت', onchange: () => { cl.note = note.value; save(); } });
    const collect = () => ({ ...cl, note: note.value });
    note.value = cl.note || '';
    return h('div', { class: 'co-chk' }, h('div', { class: 'ld-eg' },
      h('label', { class: 'field' }, h('span', null, 'قطعهٔ رنگ‌شده'), painted), sel('chassis', 'شاسی'), sel('tray', 'سینی جلو'), sel('trunk', 'کف صندوق'), sel('impact', 'ضربه / تصادف')), note);
  };
  const row = (x, rejectedTab) => {
    const p = x.post;
    const s = st.ads[x.token];
    const hinted = (x.hints || []).length > 0;
    const pills = [];
    if (s && s.state === 'new') pills.push(h('span', { class: 'ld-pill done' }, 'تازه'));
    if (s && s.state === 'ok') pills.push(h('span', { class: 'ld-pill done' }, 'تأییدشده'));
    if (!s) pills.push(h('span', { class: 'ld-pill' }, 'بررسی‌نشده'));
    for (const t of x.hints || []) pills.push(h('span', { class: 'ld-pill warn', title: 'اشارهٔ متن آگهی؛ فقط راهنماست' }, `اشاره: ${t}`));
    if (x.trimUnknown) pills.push(h('span', { class: 'ld-pill' }, 'تیپ نامشخص'));
    if (NojaDeals.invalidPrice(p)) pills.push(h('span', { class: 'ld-pill urgent' }, 'قیمت نامعتبر'));
    if (rejectedTab && x.reason) pills.push(h('span', { class: 'ld-pill lost' }, x.reason));
    const photos = h('button', { class: 'btn sm', type: 'button', onclick: () => {
      if (p.url) window.open(p.url, '_blank', 'noopener');
      st.open = st.open === x.token ? null : x.token;
      if (!s || s.state === 'new') setAd(x.token, { state: 'seen' }); else draw();
    } }, 'بررسی عکس‌ها');
    const actions = rejectedTab
      ? h('div', { class: 'co-btns' }, ro ? null : h('button', { class: 'btn sm', type: 'button', onclick: () => setAd(x.token, { state: 'seen' }) }, 'بازگردانی'))
      : h('div', { class: 'co-btns' }, photos,
        ro ? null : h('button', { class: `btn sm${hinted ? '' : ' primary'}`, type: 'button', onclick: () => setAd(x.token, { state: 'ok' }) }, 'تأیید'),
        ro ? null : h('button', { class: 'btn sm', type: 'button', onclick: () => { st.rejecting = st.rejecting === x.token ? null : x.token; draw(); } }, 'رد'));
    return h('div', { class: 'co-ad' },
      h('div', { class: 'co-t' }, p.title || 'آگهی'),
      h('div', { class: 'co-s' }, h('b', { class: 'num' }, p.price ? `${formatPrice(p.price)} تومان` : 'بدون قیمت'), ' ', x.pct != null || x.deal ? ldPct(x) : null,
        p.mileage != null ? h('span', { class: 'muted' }, ` · ${formatPrice(p.mileage)} کیلومتر`) : null),
      h('div', { class: 'co-pills' }, pills), actions,
      st.rejecting === x.token ? h('div', { class: 'co-btns' }, st.reasons.map((r) => h('button', { class: 'btn sm', type: 'button', onclick: () => { st.rejecting = null; setAd(x.token, { state: 'rejected', reason: r }); } }, r))) : null,
      st.open === x.token ? checklist(x) : null);
  };

  // ----- the three sections -----
  const secs = [['opts', 'گزینه‌ها'], ['rej', 'رد شده‌ها'], ['srch', 'جستجوها']];
  const draw = () => {
    const c = compute();
    const opts = c ? c.split.options : [];
    const rej = c ? c.split.rejected : [];
    const tab = ([k, t]) => h('button', { type: 'button', role: 'tab', 'aria-selected': String(st.sec === k), onclick: () => { st.sec = k; draw(); } },
      t, h('small', null, ` ${fa(k === 'opts' ? opts.length : k === 'rej' ? rej.length : (want().models || []).length ? 1 : 0)}`));
    const body = [];
    if (!c) body.push(h('div', { class: 'empty' }, 'مدل و بودجهٔ مشتری را در بالا پر کن؛ بعد گزینه‌ها پیدا می‌شوند.'));
    else if (st.sec === 'opts') {
      if (opts.length < 3) {
        const n = M.relaxedCounts(want(), App.marketPosts, App.deals, { now: Date.now(), life: App.life });
        body.push(h('details', { class: 'co-why' }, h('summary', null, 'چرا کم است؟'),
          h('div', null, `با همین فیلترها ${fa(n.asked)} آگهی · بدون بودجه ${fa(n.noBudget)} · بدون سال ${fa(n.noYear)} · بدون کیلومتر ${fa(n.noKm)} · بدون تیپ ${fa(n.noTrim)}`)));
      }
      body.push(...(opts.length ? opts.slice(0, st.more ? 1e6 : CO_SHOW).map((x) => row(x, false)) : [h('div', { class: 'empty' }, 'فعلاً گزینه‌ای نیست.')]));
      if (opts.length > CO_SHOW && !st.more) body.push(h('button', { class: 'btn sm', type: 'button', onclick: () => { st.more = true; draw(); } }, `نمایش بقیه (${fa(opts.length - CO_SHOW)})`));
    } else if (st.sec === 'rej') {
      body.push(...(rej.length ? rej.map((x) => row(x, true)) : [h('div', { class: 'empty' }, 'آگهی ردشده‌ای نیست.')]));
    }
    if (st.sec === 'srch') {
      const w = want();
      const m = (w.models || [])[0];
      body.push(h('div', { class: 'co-ad' },
        h('div', { class: 'co-t' }, m ? `${m.label} · از ${fa(Math.max(w.minYear || 0, w.yearMin || 0) || '—')} · ${formatPrice(w.priceMin || 0)} تا ${formatPrice(w.priceMax || 0)}` : 'مدل مشخص نیست'),
        h('div', { class: 'co-s muted' }, 'هر ۳ ساعت (۰۸ تا ۲۲) خودکار؛ جستجوی یکسان بین پرونده‌ها یک‌بار انجام می‌شود (دیوار، باما، همراه).'),
        ro || !m ? null : h('div', { class: 'co-btns' }, h('button', { class: 'btn sm', type: 'button', onclick: async () => { try { await call('run-now', {}); toast('به نوبت ربات رفت'); } catch (e) { toast(e.message, 'err'); } } }, 'همین حالا'))));
    }
    // the candidates now live on the case page (#/cases/:id); here only the want is edited
    void tab; void body;
    lists.replaceChildren(h('a', { class: 'btn primary', href: `#/cases/${cur().id}` }, 'دیدن گزینه‌ها در صفحهٔ پرونده'));
  };
  if (ctl.wantOnly) return wantForm(); // the case page edits the wants with its own «ذخیره»
  root.append(wantForm(), lists);
  ctl.onSaved = draw;
  draw();
  call('ads').then((r) => { st.ads = r.ads || {}; st.reasons = r.reasons || []; st.loaded = true; draw(); }).catch(() => {});
  root.redraw = draw;
  return root;
}
