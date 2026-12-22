/* Radyab design system: the long-form pattern (design-system section 12).
   dsSectionize(form, firstTitle): the loose children of a form become titled white groups (a new group at every <h3>),
   the footer row (.ld-edit-a) stays last and sticky; a «saved» indicator in it follows the edits. Markup only: the
   fields keep their data-k, so the code that reads them does not change. */
function dsSectionize(form, firstTitle) {
  const kids = Array.from(form.children);
  const foot = kids.filter((k) => k.classList.contains('ld-edit-a') || k.classList.contains('cs-actions'));
  const secs = [];
  let cur = null;
  const start = (title) => { cur = h('section', { class: 'fs' }, title ? h('h4', null, title) : null); secs.push(cur); };
  start(firstTitle);
  for (const k of kids) {
    if (foot.includes(k)) continue;
    if (k.tagName === 'H3') { start(k.textContent); continue; }
    cur.append(k);
  }
  const used = secs.filter((s) => s.children.length > (s.querySelector(':scope > h4') ? 1 : 0));
  form.replaceChildren(...used, ...foot);
  form.classList.add('ds-form');
  if (foot[0] && foot[0].classList.contains('ld-edit-a')) {
    const sv = h('span', { class: 'sv', role: 'status' }, 'ذخیره شد');
    foot[0].append(sv);
    const dirty = () => { sv.classList.add('dirty'); sv.textContent = 'تغییر ذخیره‌نشده'; };
    form.addEventListener('input', dirty);
    form.addEventListener('change', dirty);
  }
  return form;
}

/** One titled white group: `nodes` go into the 2-column grid (1 column on a phone). */
function dsSection(title, nodes) {
  return h('section', { class: 'fs' }, h('h4', null, title), h('div', { class: 'ld-eg' }, nodes));
}
/** A field that takes the whole row of the grid. */
function dsWide(node) { if (node) node.classList.add('wide'); return node; }
/** The body of a dialog: the groups, the error line, and the «saved / unsaved» indicator that follows the edits. */
function dsDialogBody(sections, err) {
  const sv = h('span', { class: 'sv', role: 'status' }, 'ذخیره شد');
  const body = h('div', { class: 'ds-dlg' }, ...sections, err || null, sv);
  const dirty = () => { sv.classList.add('dirty'); sv.textContent = 'تغییر ذخیره‌نشده'; };
  body.addEventListener('input', dirty);
  body.addEventListener('change', dirty);
  return body;
}

/** A file input with its own Persian button and file name (the browser's English one stays hidden). Returns the element to place; the input keeps working as before. */
function dsFilePick(input, label = 'انتخاب فایل') {
  input.classList.add('sr-only');
  const name = h('span', { class: 'file-name muted' }, 'فایلی انتخاب نشده');
  const refresh = () => { const f = input.files && input.files[0]; name.textContent = f ? f.name : 'فایلی انتخاب نشده'; };
  input.addEventListener('change', refresh);
  const poll = setInterval(() => { if (!input.isConnected) { clearInterval(poll); return; } refresh(); }, 600);
  return h('label', { class: 'file-pick' }, input, h('span', { class: 'btn sm' }, icon('upload', 'sm'), label), name);
}

/** One labelled control of a repeated row: the label is hidden on a wide screen and shown on a phone, where the row becomes a card. */
function rowField(label, el, cls = '') {
  return h('label', { class: `rf${cls ? ' ' + cls : ''}` }, h('span', { class: 'rf-l' }, label), el);
}
