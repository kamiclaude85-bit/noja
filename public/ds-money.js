/* Radyab design system: the shared money / unit input.
   - moneyField: the person TYPES million toman (decimals allowed, up to 6 digits, so every exact toman is reachable),
     thousands separators while typing, and the full amount in words below. The field keeps the storage unit of
     its call site: `store: 'toman'` (value in full toman, exact) or `store: 'million'` (whole millions).
     `el.value` (and e.target.value) give the stored digits grouped, exactly like the old moneyInput did,
     so the code around a field does not change.
   - unitField: the same look for km and other plain numbers, with its own suffix. */
(function (root) {
  const EN = (s) => String(s == null ? '' : s).replace(/[۰-۹]/g, (c) => c.charCodeAt(0) - 0x06F0).replace(/[٠-٩]/g, (c) => c.charCodeAt(0) - 0x0660).replace(/[٫/]/g, '.');
  const group = (d) => String(d).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const digitsOf = (s) => EN(s).replace(/\D/g, '');
  const stripZeros = (d) => d.replace(/^0+(?=\d)/, '');

  /** Full toman digits → the million text shown (trailing zeros trimmed): '1500000' → '1.5', '24450000' → '24.45'. */
  function tomanToMillion(d) {
    d = stripZeros(digitsOf(d));
    if (!d) return '';
    const pad = d.padStart(7, '0');
    const int = pad.slice(0, -6).replace(/^0+(?=\d)/, '');
    const frac = pad.slice(-6).replace(/0+$/, '');
    return frac ? `${int}.${frac}` : int;
  }
  /** A typed million text → full toman digits ('' when empty): '24.45' → '24450000'. Never rounds (6 decimals = 1 toman). */
  function millionToToman(s) {
    s = EN(s).replace(/[^0-9.]/g, '');
    if (!s) return '';
    const i = s.indexOf('.');
    const int = (i < 0 ? s : s.slice(0, i)).replace(/\./g, '');
    const frac = i < 0 ? '' : s.slice(i + 1).replace(/\./g, '').slice(0, 6);
    if (!int && !frac) return '';
    return stripZeros(`${int}${frac.padEnd(6, '0')}`) || '0';
  }

  /** Car prices only: a TYPED number under 100 means billion toman (6 → 6,000,000,000), else million. */
  const isBillion = (s) => { const n = Number(EN(s).replace(/[^0-9.]/g, '')); return n > 0 && n < 100; };
  function carToman(s) {
    const t = millionToToman(s);
    return t && isBillion(s) ? String(Number(t) * 1000) : t;
  }

  const ONES = ['', 'یک', 'دو', 'سه', 'چهار', 'پنج', 'شش', 'هفت', 'هشت', 'نه', 'ده', 'یازده', 'دوازده', 'سیزده', 'چهارده', 'پانزده', 'شانزده', 'هفده', 'هجده', 'نوزده'];
  const TENS = ['', '', 'بیست', 'سی', 'چهل', 'پنجاه', 'شصت', 'هفتاد', 'هشتاد', 'نود'];
  const HUND = ['', 'صد', 'دویست', 'سیصد', 'چهارصد', 'پانصد', 'ششصد', 'هفتصد', 'هشتصد', 'نهصد'];
  const SCALE = ['', 'هزار', 'میلیون', 'میلیارد', 'هزار میلیارد'];
  const triplet = (n) => {
    const parts = [];
    if (n >= 100) parts.push(HUND[Math.floor(n / 100)]);
    n %= 100;
    if (n >= 20) { parts.push(TENS[Math.floor(n / 10)]); if (n % 10) parts.push(ONES[n % 10]); } else if (n) parts.push(ONES[n]);
    return parts.join(' و ');
  };
  /** Full toman digits → words: '1500000000' → 'یک میلیارد و پانصد میلیون تومان' ('' when empty or too big). */
  function moneyWords(tomanDigits) {
    const d = stripZeros(digitsOf(tomanDigits));
    if (!d) return '';
    if (d === '0') return 'صفر تومان';
    if (d.length > 15) return '';
    const pad = d.padStart(Math.ceil(d.length / 3) * 3, '0');
    const out = [];
    for (let i = 0; i < pad.length; i += 3) {
      const n = Number(pad.slice(i, i + 3));
      const sc = (pad.length - i) / 3 - 1;
      if (!n) continue;
      out.push(sc === 4 ? `${triplet(n)} هزار میلیارد` : `${triplet(n)}${SCALE[sc] ? ` ${SCALE[sc]}` : ''}`);
    }
    return `${out.join(' و ')} تومان`;
  }

  const realValue = typeof HTMLInputElement !== 'undefined' ? Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value') : null;
  /** full toman digits → the million text with thousands separators in the integer part: '1500000000' → '1,500' */
  const tomanDisplay = (d) => { const [i, f] = tomanToMillion(d).split('.'); return group(i) + (f ? `.${f}` : ''); };

  /** The shared builder. `kind`: 'money' (million display, words) or 'unit' (plain integer with a suffix). */
  function build(kind, attrs, onValue) {
    attrs = { ...(attrs || {}) };
    const store = kind === 'money' ? (attrs.store === 'million' ? 'million' : 'toman') : 'plain';
    const suffix = attrs.suffix || (kind === 'money' ? (attrs.car ? 'میلیون' : 'میلیون تومان') : ''); // car fields: the words line says «تومان»
    // `car: true` = a car price (carToman). It applies to what is typed, never to a value the code put there.
    const car = kind === 'money' && !!attrs.car;
    const decimals = car || (kind === 'money' && store === 'toman');
    let typed = false;
    const initial = attrs.value;
    const wrapAttrs = {};
    for (const k of ['style', 'class', 'hidden', 'id']) if (k in attrs) { wrapAttrs[k] = attrs[k]; }
    for (const k of Object.keys(attrs)) if (k.startsWith('data-')) wrapAttrs[k] = attrs[k];
    for (const k of ['car', 'store', 'suffix', 'value', 'style', 'class', 'hidden', 'id']) delete attrs[k];
    for (const k of Object.keys(attrs)) if (k.startsWith('data-')) delete attrs[k];

    const input = h('input', { dir: 'ltr', inputmode: decimals ? 'decimal' : 'numeric', autocomplete: 'off', ...attrs });
    const words = kind === 'money' ? h('div', { class: 'words', 'aria-live': 'polite' }) : null;
    // a whole-number field never takes a decimal point silently: the key is refused and this line says why
    const hint = decimals ? null : h('div', { class: 'mf-hint', role: 'status', hidden: true }, kind === 'money' ? 'فقط میلیون کامل' : 'فقط عدد صحیح');
    const unit = suffix ? h('em', null, suffix) : null;
    const wrap = h('div', { ...wrapAttrs, class: `money-field${wrapAttrs.class ? ` ${wrapAttrs.class}` : ''}` },
      h('div', { class: 'money' }, input, unit), words, hint);
    let hintT = null; let fracRefused = false;
    const flashHint = () => { if (!hint) return; hint.hidden = false; clearTimeout(hintT); hintT = setTimeout(() => { hint.hidden = true; }, 3000); };
    if (suffix) input.style.setProperty('--sfx', String(Array.from(car ? 'میلیارد' : suffix).length));

    const raw = (el) => realValue.get.call(el);
    const setRaw = (el, v) => realValue.set.call(el, v);
    /** typed text → the display text */
    const fmt = (text) => {
      let s = EN(text).replace(/[^0-9.]/g, '');
      if (!decimals) s = s.split('.')[0];
      const i = s.indexOf('.');
      let int = (i < 0 ? s : s.slice(0, i)).replace(/^0+(?=\d)/, '');
      const frac = i < 0 ? null : s.slice(i + 1).replace(/\./g, '').slice(0, 6);
      if (frac !== null && !int) int = '0';
      return group(int) + (frac === null ? '' : `.${frac}`);
    };
    /** the stored digits for what is shown */
    const stored = () => {
      const t = raw(input);
      if (kind !== 'money') return digitsOf(t);
      if (car && typed) {
        const toman = carToman(t);
        return store === 'toman' || !toman ? toman : String(Math.round(Number(toman) / 1e6));
      }
      if (store === 'toman') return millionToToman(t);
      return digitsOf(t);
    };
    const tomanForWords = () => { const d = stored(); return store === 'million' && d ? `${d}000000` : d; };
    const paintWords = () => {
      if (words) { const w = moneyWords(tomanForWords()); words.textContent = w; words.hidden = !w; }
      if (car && unit) unit.textContent = typed && isBillion(raw(input)) ? 'میلیارد' : suffix;
    };
    /** a stored value in → the display out (what a call site sets with el.value = …) */
    const show = (v) => {
      typed = false;
      const d = digitsOf(v);
      if (kind !== 'money') setRaw(input, group(d));
      else if (store === 'toman') setRaw(input, d ? tomanDisplay(d) : '');
      else setRaw(input, group(d));
      paintWords();
    };
    const get = function () { return group(stored()); };
    for (const el of [input, wrap]) {
      Object.defineProperty(el, 'value', { configurable: true, get: () => get(), set: (v) => show(v) });
    }
    Object.defineProperty(wrap, 'disabled', { configurable: true, get: () => input.disabled, set: (v) => { input.disabled = !!v; } });
    wrap.focus = (...a) => input.focus(...a);
    wrap.select = () => input.select();
    show(initial);

    const SEP = /^[.٫/]$/;
    input.addEventListener('beforeinput', (e) => {
      if (decimals || !e.data) { if (e.inputType && e.inputType.startsWith('delete')) fracRefused = false; return; }
      if (SEP.test(e.data)) { e.preventDefault(); fracRefused = true; flashHint(); return; }
      if (fracRefused && /^[0-9۰-۹٠-٩]$/.test(e.data)) { e.preventDefault(); flashHint(); }
    });
    input.addEventListener('focus', () => { fracRefused = false; });
    input.addEventListener('input', () => {
      const text = raw(input);
      if (!decimals && /[.٫/]/.test(text)) flashHint();
      const pos = input.selectionStart == null ? text.length : input.selectionStart;
      const left = EN(text.slice(0, pos)).replace(/[^0-9.]/g, '').length;
      const next = fmt(text);
      setRaw(input, next);
      typed = true;
      let i = 0;
      if (left > 0) { let n = 0; for (; i < next.length; i++) { if (/[0-9.]/.test(next[i]) && ++n === left) { i++; break; } } }
      try { input.setSelectionRange(i, i); } catch (_) { /* the caret stays at the end */ }
      paintWords();
      if (onValue) onValue(stored());
    });
    input.addEventListener('blur', () => { // «24.50» → «24.5», «24.» → «24»
      fracRefused = false;
      if (!decimals) return;
      if (car && typed) { setRaw(input, raw(input).replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '')); return; }
      if (car && store !== 'toman') return;
      const d = stored();
      if (d) setRaw(input, tomanDisplay(d));
    });
    return wrap;
  }

  const moneyField = (attrs, onValue) => build('money', attrs, onValue);
  const unitField = (attrs, onValue) => build('unit', attrs, onValue);

  const api = { moneyField, unitField, carToman, moneyWords, tomanToMillion, millionToToman };
  Object.assign(root, api);
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : window);
