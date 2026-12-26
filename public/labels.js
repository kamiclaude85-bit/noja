/*
 * The version numbers people read (the owner's scheme: v2, v2.01, v2.02 …; v3 only when the owner says so).
 * Panel and bot are numbered apart. tools/version-labels.js adds .01 at a build to the part whose shipped
 * files changed (the hashes are how it knows) — then add that version's line to VERSIONS.md.
 * Not the `version` of version.json: src/updater.js compares that one to decide on an update.
 */
(function (root) {
  'use strict';
  const LABELS = {
    panel: 'v2.13',
    bot: 'v1.06',
    panelHash: 'e92c4955a9bea8e5',
    botHash: '3a693e6ac03233b3',
  };
  if (typeof module !== 'undefined' && module.exports) { module.exports = LABELS; return; }
  root.NojaLabels = LABELS;
  const el = document.getElementById('panelVer');
  if (el) el.textContent = `نسخهٔ پنل ${LABELS.panel.replace(/\d/g, (d) => '۰۱۲۳۴۵۶۷۸۹'[d])}`;
}(typeof globalThis !== 'undefined' ? globalThis : this));
