/* Radyab design system: tables become cards on a phone (CSS in ds.css, <=640px).
   Every table with a header row gets `ds-cards`, and each cell gets its column title in data-l.
   Pages need no change: new tables are picked up as they appear. Add class `no-cards` to keep a table as a table. */
(function () {
  const label = (table) => {
    if (table.classList.contains('no-cards') || table.dataset.dsDone === String(table.rows.length)) return;
    const head = table.tHead && table.tHead.rows[table.tHead.rows.length - 1];
    if (!head) return;
    const titles = [];
    for (const th of Array.from(head.cells)) { for (let i = 0; i < (th.colSpan || 1); i++) titles.push((th.textContent || '').trim()); }
    for (const body of Array.from(table.tBodies)) {
      for (const tr of Array.from(body.rows)) {
        let col = 0;
        for (const td of Array.from(tr.cells)) {
          if (!td.hasAttribute('data-l') && titles[col]) td.setAttribute('data-l', titles[col]);
          col += td.colSpan || 1;
        }
      }
    }
    table.classList.add('ds-cards');
    table.dataset.dsDone = String(table.rows.length);
  };
  let queued = false;
  const scan = () => { queued = false; for (const t of document.querySelectorAll('table')) label(t); };
  const queue = () => { if (!queued) { queued = true; requestAnimationFrame(scan); } };
  new MutationObserver(queue).observe(document.documentElement, { childList: true, subtree: true });
  queue();
})();
