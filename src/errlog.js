/*
 * Errors of the PC bot, for the online panel's error log (host/lib/errors.php): kept in a small file
 * until the next sync takes them (data/errors-queue.json), already cleaned of anything private.
 * The same cleaning as the host's err_scrub: a phone number, an ad token, the bot's key, a session id,
 * an e-mail address and long secret-looking strings are removed; no request body or context is kept;
 * an error from the leads code keeps only its kind.
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const MSG_MAX = 300;
const QUEUE_MAX = 60;
const LEAD_FILES = ['leads.php', 'leads.js', 'leads-page.js', 'leadparse.js', 'leadmatch.js', 'leadbot.js', 'xlsx.js'];
const DIGITS = { '۰': '0', '۱': '1', '۲': '2', '۳': '3', '۴': '4', '۵': '5', '۶': '6', '۷': '7', '۸': '8', '۹': '9', '٠': '0', '١': '1', '٢': '2', '٣': '3', '٤': '4', '٥': '5', '٦': '6', '٧': '7', '٨': '8', '٩': '9' };

/** The message without anything private. */
function scrub(text) {
  let s = String(text == null ? '' : text).replace(/[۰-۹٠-٩]/g, (c) => DIGITS[c]);
  s = s.replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, '[ایمیل]');
  s = s.replace(/(?<![\w])(?:(?:authorization|bearer)\s+[^\s,;]{3,}|(?:x-radyab-key|token|key|pass(?:word)?|secret|cookie|phpsessid)\s*[=:]\s*[^\s,;]+)/gi, '[محرمانه]');
  s = s.replace(/rk_[A-Za-z0-9]{6,}/g, '[کلید]');
  s = s.replace(/\/v\/[A-Za-z0-9_-]+/g, '/v/[آگهی]');
  s = s.replace(/(?<!\d)(?:\+?98|0098|0)?[\s-]?9(?:[\s-]?\d){9}(?!\d)/g, '[شماره]');
  s = s.replace(/(?<!\d)\d{10,}(?!\d)/g, '[عدد]');
  s = s.replace(/\b(?=\w*\d)(?=\w*[A-Za-z])[\w-]{8,40}\b/g, '[شناسه]');
  s = s.replace(/[A-Za-z0-9_+/=-]{40,}/g, '[شناسه]');
  return s.replace(/\s+/g, ' ').trim().slice(0, MSG_MAX);
}

/** The file name and line of an Error's first frame of our own code: { path, line }. */
function whereOf(err) {
  const m = /([\w.-]+\.(?:js|php)):(\d+)(?::\d+)?\)?/.exec(String((err && err.stack) || ''));
  return m ? { path: m[1], line: Number(m[2]) } : { path: '', line: 0 };
}

/** One entry for the host: { message, path, line }, or null when nothing is left of it. */
function entryOf(err, extra = {}) {
  const raw = err && err.message != null ? `${err.name && err.name !== 'Error' ? `${err.name}: ` : ''}${err.message}` : String(err);
  const w = extra.path ? { path: path.basename(String(extra.path)), line: Number(extra.line) || 0 } : whereOf(err);
  let message;
  if (LEAD_FILES.includes(w.path)) {
    const kind = /^\s*([A-Za-z\\]*(?:Error|Exception))/.exec(raw);
    message = `${kind ? kind[1] : 'خطا'} (در بخش لیدها)`;
  } else {
    message = scrub(raw);
  }
  return message ? { message, path: w.path, line: w.line } : null;
}

class ErrorQueue {
  constructor(dataDir) {
    this.file = dataDir ? path.join(dataDir, 'errors-queue.json') : null;
    this.items = [];
    try { this.items = JSON.parse(fs.readFileSync(this.file, 'utf8')); if (!Array.isArray(this.items)) this.items = []; } catch (_) { /* none */ }
  }

  save() {
    if (!this.file) return;
    try { fs.writeFileSync(this.file, JSON.stringify(this.items)); } catch (_) { /* silent */ }
  }

  /** Never throws. */
  add(err, extra) {
    try {
      const e = entryOf(err, extra);
      if (!e) return;
      this.items.push(e);
      if (this.items.length > QUEUE_MAX) this.items.splice(0, this.items.length - QUEUE_MAX);
      this.save();
    } catch (_) { /* silent */ }
  }

  peek(n = 20) { return this.items.slice(0, n); }

  /** The first n went up with a sync. */
  drop(n) {
    if (!n) return;
    this.items.splice(0, n);
    this.save();
  }
}

module.exports = { scrub, entryOf, ErrorQueue, LEAD_FILES };
