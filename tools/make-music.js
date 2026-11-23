/*
 * The story's music: an original track made here in code (no one else's music, so no copyright
 * trouble on Instagram). make-story puts media/brand/story-music.wav under every video.
 *
 * Every style is on a 120 bpm grid: a car stays 4 s on screen = 2 bars, so each slide change
 * falls on a bar, with a rise into it and a hit on it. Styles:
 *   news      — TV news opener (the one in use): clock ticks, staccato strings, brass, timpani
 *   calm      — electric piano chords (Fmaj7 Em7 Dm7 Cmaj7), soft half-time drums, warm bass
 *   cinematic — piano arpeggios, string pad, deep drum hits, no hi-hats (C G Am F)
 *   energetic — pumping synth chords, a catchy lead hook, four-on-the-floor (Am F C G)
 *
 *   node tools/make-music.js [style]           → media/brand/music-<style>.wav
 *   node tools/make-music.js [style] --use     → also media/brand/story-music.wav (the one in use)
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const RATE = 44100;
const BEAT = 0.5; // 120 bpm
const BAR = 4 * BEAT;
const SLIDE = 2 * BAR; // one car: 4 s
const SLIDES = 8; // long enough for 8 cars; make-story cuts it to the video
const LEN = SLIDES * SLIDE + 2.5;
const N = Math.ceil(LEN * RATE);
const BRAND = path.join(__dirname, '..', 'media', 'brand');

const midi = (m) => 440 * 2 ** ((m - 69) / 12);
let seed = 12345; // the same «random» every run: the track never changes by itself
const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return (seed / 0x7fffffff) * 2 - 1; };

// ---------- the mix: a dry bus and a reverb send ----------
const L = new Float32Array(N); const R = new Float32Array(N);
const RL = new Float32Array(N); const RR = new Float32Array(N);
const DUCK = new Float32Array(N).fill(1); // for the «pumping» of the energetic style

/** Adds a sound from t0 for dur seconds: fn(t, dur) → sample; pan −1…1; rev = how much goes to the reverb. */
function add(t0, dur, gain, pan, fn, rev = 0, duck = false) {
  const s0 = Math.max(0, Math.floor(t0 * RATE));
  const s1 = Math.min(N, Math.floor((t0 + dur) * RATE));
  const p = Math.max(-1, Math.min(1, pan));
  const gl = gain * Math.cos(((p + 1) * Math.PI) / 4);
  const gr = gain * Math.sin(((p + 1) * Math.PI) / 4);
  for (let i = s0; i < s1; i++) {
    const v = fn(i / RATE - t0, dur) * (duck ? DUCK[i] : 1);
    L[i] += v * gl; R[i] += v * gr;
    if (rev) { RL[i] += v * gl * rev; RR[i] += v * gr * rev; }
  }
}
const lowpass = (k) => { let y = 0; return (x) => (y += k * (x - y)); };
const saw = (f, t) => 2 * ((f * t) % 1) - 1;
const env = (t, dur, a, rel) => Math.min(1, t / a) * (t > dur ? Math.exp(-(t - dur) / rel) : 1);

// ---------- instruments ----------
const I = {
  kick(t0, g = 0.8) { add(t0, 0.5, g, 0, (t) => Math.sin(2 * Math.PI * (45 * t + (110 / 30) * (1 - Math.exp(-t * 30)))) * Math.exp(-t * 7)); },
  deepHit(t0, g = 0.7) {
    add(t0, 1.6, g, 0, (t) => Math.sin(2 * Math.PI * (36 * t + 2.5 * (1 - Math.exp(-t * 16)))) * Math.exp(-t * 2.6), 0.25);
    const lp = lowpass(0.05);
    add(t0, 0.8, g * 0.25, 0, (t) => lp(rnd()) * Math.exp(-t * 5), 0.4);
  },
  snare(t0, g = 0.25, bright = 0.25) {
    const lp = lowpass(bright);
    add(t0, 0.3, g, -0.05, (t) => (lp(rnd()) * 2 + Math.sin(2 * Math.PI * 190 * t) * Math.exp(-t * 30) * 0.5) * Math.exp(-t * 16), 0.3);
  },
  rim(t0, g = 0.12) { add(t0, 0.05, g, 0.2, (t) => Math.sin(2 * Math.PI * 1700 * t) * Math.exp(-t * 90), 0.2); },
  hat(t0, g = 0.04, pan = 0.3) { let p = 0; add(t0, 0.05, g, pan, (t) => { const n = rnd(); const h = n - p; p = n; return h * Math.exp(-t * 80); }); },
  shaker(t0, g = 0.03) {
    const lp = lowpass(0.5); let p = 0;
    add(t0, 0.09, g, -0.3, (t) => { const n = lp(rnd()); const h = n - p; p = n; return h * Math.sin(Math.PI * Math.min(1, t / 0.09)); });
  },
  bass(t0, dur, m, g = 0.3, tone = 0.08) {
    const lp = lowpass(tone);
    add(t0, dur + 0.05, g, 0, (t, d) => lp(saw(midi(m), t) * 0.5 + Math.sin(2 * Math.PI * midi(m) * t)) * env(t, d - 0.05, 0.004, 0.03));
  },
  // electric piano: two-operator FM, a bell-like start that settles, a little tremolo
  epiano(t0, dur, m, g = 0.07, pan = 0) {
    const f = midi(m);
    add(t0, dur + 0.6, g, pan, (t, d) => {
      const idx = 1.8 * Math.exp(-t * 6) + 0.25;
      const v = Math.sin(2 * Math.PI * f * t + idx * Math.sin(2 * Math.PI * f * t));
      return v * Math.exp(-t * 1.2) * env(t, d - 0.6, 0.003, 0.15) * (1 + 0.12 * Math.sin(2 * Math.PI * 4.5 * t));
    }, 0.35);
  },
  // piano: harmonics that die away, the higher ones faster
  piano(t0, m, g = 0.08, pan = 0, len = 1.6) {
    const f = midi(m);
    add(t0, len, g, pan, (t) => {
      let v = 0;
      for (let h = 1; h <= 6; h++) v += (Math.sin(2 * Math.PI * f * h * (1 + 0.0004 * h * h) * t) * Math.exp(-t * (1.5 + h * 1.4))) / h;
      return v * Math.min(1, t / 0.003);
    }, 0.45);
  },
  strings(t0, dur, m, g = 0.03, pan = 0) {
    for (const det of [-0.18, 0, 0.18]) {
      const lp = lowpass(0.035);
      add(t0, dur + 0.8, g, pan + det, (t, d) => lp(saw(midi(m) * (1 + det / 100), t)) * env(t, d - 0.8, 0.6, 0.35) * (1 + 0.05 * Math.sin(2 * Math.PI * 5 * t)), 0.5);
    }
  },
  synthChord(t0, dur, m, g = 0.035, pan = 0) {
    for (const det of [-0.12, 0.12]) {
      const lp = lowpass(0.09);
      add(t0, dur + 0.1, g, pan + det * 3, (t, d) => lp(saw(midi(m) * (1 + det / 100), t)) * env(t, d - 0.1, 0.01, 0.05), 0.2, true);
    }
  },
  lead(t0, dur, m, g = 0.07) {
    const f = midi(m);
    const lp = lowpass(0.25);
    add(t0, dur + 0.15, g, 0.1, (t, d) => lp(saw(f * (1 + 0.003 * Math.sin(2 * Math.PI * 5.5 * t)), t) * 0.6 + Math.sin(2 * Math.PI * f * t) * 0.6) * env(t, d - 0.15, 0.01, 0.08), 0.35);
  },
  // air rising into the next slide: noise that opens up
  whoosh(tEnd, dur = 0.7, g = 0.18) {
    let y = 0;
    add(tEnd - dur, dur, g, 0, (t, d) => { const k = 0.01 + 0.4 * (t / d) ** 2; y += k * (rnd() - y); return y * (t / d) ** 2; }, 0.3);
  },
  // news-style sounds
  tick(t0, g = 0.06, hi = true) { add(t0, 0.03, g, 0.35, (t) => Math.sin(2 * Math.PI * (hi ? 2600 : 1900) * t) * Math.exp(-t * 160)); },
  stacc(t0, m, g = 0.05, pan = 0) {
    for (const det of [-0.1, 0.1]) {
      const lp = lowpass(0.2);
      add(t0, 0.16, g, pan + det * 2, (t) => lp(saw(midi(m) * (1 + det / 100), t)) * Math.min(1, t / 0.004) * Math.exp(-t * 22), 0.25);
    }
  },
  brass(t0, dur, m, g = 0.04, pan = 0) {
    for (const det of [-0.15, 0, 0.15]) {
      let y = 0;
      add(t0, dur + 0.12, g, pan + det, (t, d) => {
        const k = 0.05 + 0.3 * Math.exp(-t * 9); // bright on the attack, then mellow
        y += k * (saw(midi(m) * (1 + det / 100), t) - y);
        return y * env(t, d - 0.12, 0.02, 0.06);
      }, 0.35);
    }
  },
  timpani(t0, m, g = 0.35) {
    const f = midi(m);
    add(t0, 1, g, 0, (t) => (Math.sin(2 * Math.PI * f * t * (1 + 0.05 * Math.exp(-t * 20))) + 0.4 * Math.sin(2 * Math.PI * f * 1.5 * t) * Math.exp(-t * 6)) * Math.exp(-t * 4) * Math.min(1, t / 0.002), 0.3);
  },
  cymbal(t0, g = 0.06, len = 2.5) { let p = 0; add(t0, len, g, 0, (t) => { const n = rnd(); const h = n - p; p = n; return h * Math.exp(-t * 2.2); }, 0.3); },
  revCymbal(tEnd, dur = 1.2, g = 0.08) { let p = 0; add(tEnd - dur, dur, g, 0, (t, d) => { const n = rnd(); const h = n - p; p = n; return h * (t / d) ** 3; }, 0.2); },
  riser(tEnd, dur = 1, m = 72, g = 0.03) {
    add(tEnd - dur, dur, g, 0, (t, d) => Math.sin(2 * Math.PI * midi(m) * (t + (t * t) / d)) * (t / d) ** 2, 0.4);
  },
};

// ---------- the three styles ----------
const STYLES = {
  calm() {
    const CH = [[53, 57, 60, 64], [52, 55, 59, 62], [50, 53, 57, 60], [48, 52, 55, 59]]; // Fmaj7 Em7 Dm7 Cmaj7
    const ROOT = [41, 40, 38, 36];
    for (let bar = 0; bar < SLIDES * 2; bar++) {
      const t = bar * BAR; const c = bar % 4;
      // electric piano: the chord on 1, a soft push before 3
      for (const [k, m] of CH[c].entries()) {
        I.epiano(t + k * 0.012, 1.4, m + 12, 0.055, (k - 1.5) / 3);
        I.epiano(t + 1.75 + k * 0.012, 0.6, m + 12, 0.035, (k - 1.5) / 3);
      }
      I.bass(t, 1.2, ROOT[c], 0.28, 0.05);
      I.bass(t + 1.5, 0.45, ROOT[c] + 7, 0.2, 0.05);
      if (bar === 0) continue;
      // half-time: kick on 1 (and a little one before 3), snare on 3, shuffled hats
      I.kick(t, 0.6); I.kick(t + 1.25, 0.35); I.snare(t + 1, 0.16, 0.12);
      for (let e = 0; e < 8; e++) I.hat(t + e * 0.25 + (e % 2 ? 0.04 : 0), e % 2 ? 0.018 : 0.03, 0.25);
      // a short melody every second bar
      if (bar % 2 === 1) [[0, 76], [0.5, 74], [0.75, 72], [1.25, 69]].forEach(([d, m]) => I.epiano(t + d, 0.35, m, 0.045, 0.3));
    }
    for (let s = 1; s < SLIDES; s++) { I.whoosh(s * SLIDE, 0.6, 0.1); I.rim(s * SLIDE, 0.08); }
  },
  cinematic() {
    const CH = [[48, 52, 55], [43, 47, 50], [45, 48, 52], [41, 45, 48]]; // C G Am F
    const ROOT = [36, 31, 33, 29];
    for (let bar = 0; bar < SLIDES * 2; bar++) {
      const t = bar * BAR; const c = bar % 4;
      CH[c].forEach((m, k) => I.strings(t, BAR, m + 12, 0.026, (k - 1) * 0.4));
      I.bass(t, BAR - 0.05, ROOT[c], 0.24, 0.03);
      // piano arpeggio in eighths: root, fifth, octave, third…
      const arp = [CH[c][0] + 12, CH[c][2] + 12, CH[c][0] + 24, CH[c][1] + 24, CH[c][2] + 24, CH[c][1] + 24, CH[c][0] + 24, CH[c][2] + 12];
      arp.forEach((m, e) => I.piano(t + e * 0.25, m, e === 0 ? 0.075 : 0.055, e % 2 ? 0.25 : -0.25));
      if (bar === 0) continue;
      I.kick(t, 0.45); I.kick(t + 1, 0.3); I.snare(t + 1, 0.1, 0.08);
      for (let e = 0; e < 4; e++) I.shaker(t + e * 0.5 + 0.25, 0.025);
    }
    for (let s = 0; s < SLIDES; s++) { I.deepHit(s * SLIDE, s ? 0.6 : 0.45); if (s) I.riser(s * SLIDE, 1, 67, 0.02); }
  },
  // TV news opener: a clock ticking in sixteenths, staccato strings driving on D, brass stabs on
  // each bar, timpani, and a big hit with a cymbal on every slide change (D minor: Dm Bb C A)
  news() {
    const CH = [[50, 53, 57], [46, 50, 53], [48, 52, 55], [45, 49, 52]];
    const ROOT = [38, 34, 36, 33];
    const OST = [0, 0, 12, 0, 7, 0, 12, 7, 0, 0, 12, 0, 7, 12, 10, 7]; // the string figure, on the chord's root
    for (let bar = 0; bar < SLIDES * 2; bar++) {
      const t = bar * BAR; const c = bar % 4;
      const first = bar === 0;
      // the clock: sixteenths, every beat a little louder
      for (let s = 0; s < 16; s++) I.tick(t + s * 0.125, s % 4 === 0 ? 0.07 : 0.035, s % 4 === 0);
      // staccato strings on the root, two octaves
      OST.forEach((d, s) => { I.stacc(t + s * 0.125, ROOT[c] + 24 + d, s % 4 === 0 ? 0.05 : 0.036, -0.3); I.stacc(t + s * 0.125, ROOT[c] + 12 + d, 0.03, 0.3); });
      // pulsing bass in eighths
      for (let e = 0; e < 8; e++) I.bass(t + e * 0.25, 0.2, ROOT[c], 0.24, 0.07);
      if (first) continue;
      // brass: a long chord on 1, a short stab on the «and» of 3
      CH[c].forEach((m, k) => { I.brass(t, 0.9, m + 12, 0.034, (k - 1) * 0.5); I.brass(t + 1.25, 0.18, m + 12, 0.03, (k - 1) * 0.5); });
      // drums: timpani on 1 and 3, kick driving, snare on 2 and 4
      I.timpani(t, ROOT[c] + 12, 0.3); I.timpani(t + 1, ROOT[c] + 12, 0.22); I.timpani(t + 1.75, ROOT[c] + 19, 0.18);
      for (let b = 0; b < 4; b++) { I.kick(t + b * BEAT, 0.7); if (b % 2) I.snare(t + b * BEAT, 0.2, 0.22); }
    }
    // every slide change: a reverse cymbal into it, then a big hit, a crash and a brass chord
    for (let s = 0; s < SLIDES; s++) {
      const t = s * SLIDE;
      if (s) I.revCymbal(t, 1.2, 0.09);
      I.deepHit(t, 0.75);
      I.cymbal(t, s ? 0.07 : 0.05);
      if (s) [62, 65, 69].forEach((m, k) => I.brass(t, 0.3, m, 0.045, (k - 1) * 0.5));
    }
  },
  energetic() {
    const CH = [[57, 60, 64], [53, 57, 60], [48, 52, 55], [55, 59, 62]]; // Am F C G
    const ROOT = [45, 41, 48, 43];
    // the pumping: chords dip after each kick
    for (let i = 0; i < N; i++) { const ph = ((i / RATE) % BEAT) / BEAT; DUCK[i] = 0.35 + 0.65 * Math.min(1, ph / 0.55) ** 1.5; }
    const HOOK = [[0, 76, 0.25], [0.5, 76, 0.25], [0.75, 79, 0.25], [1.25, 76, 0.25], [1.5, 74, 0.25], [1.75, 72, 0.5]];
    for (let bar = 0; bar < SLIDES * 2; bar++) {
      const t = bar * BAR; const c = bar % 4;
      for (const m of CH[c]) for (let b = 0; b < 4; b++) I.synthChord(t + b * BEAT + 0.25, 0.22, m + 12, 0.03);
      for (let e = 0; e < 8; e++) I.bass(t + e * 0.25, 0.22, ROOT[c] - 12 + (e % 2 ? 12 : 0), 0.26, 0.1);
      for (let b = 0; b < 4; b++) {
        I.kick(t + b * BEAT, bar === 0 ? 0.5 : 0.8);
        I.hat(t + b * BEAT + 0.25, 0.04);
        if (b % 2) I.snare(t + b * BEAT, 0.2, 0.2);
      }
      // the hook on every bar but the first, ending on the chord's own note
      if (bar > 0) HOOK.forEach(([d, m, len], k) => I.lead(t + d, len, k === HOOK.length - 1 ? CH[c][0] + 12 : m, 0.06));
    }
    for (let s = 1; s < SLIDES; s++) { I.whoosh(s * SLIDE, 0.7, 0.16); I.deepHit(s * SLIDE, 0.35); }
  },
};

// ---------- reverb: four combs and two all-passes on the send ----------
function reverb(inp, out, wet) {
  const combs = [1557, 1617, 1491, 1422].map((d) => ({ d, buf: new Float32Array(d), i: 0, lp: 0 }));
  const aps = [225, 556].map((d) => ({ d, buf: new Float32Array(d), i: 0 }));
  for (let n = 0; n < N; n++) {
    let s = 0;
    for (const c of combs) {
      const y = c.buf[c.i];
      c.lp += 0.3 * (y - c.lp);
      c.buf[c.i] = inp[n] + c.lp * 0.82;
      c.i = (c.i + 1) % c.d;
      s += y;
    }
    for (const a of aps) { const y = a.buf[a.i]; a.buf[a.i] = s + y * 0.5; a.i = (a.i + 1) % a.d; s = y - s * 0.5; }
    out[n] += s * wet;
  }
}

function writeWav(file) {
  let peak = 0;
  for (let i = 0; i < N; i++) {
    const fade = i > N - 2 * RATE ? (N - i) / (2 * RATE) : 1;
    L[i] = Math.tanh(L[i]) * fade; R[i] = Math.tanh(R[i]) * fade;
    peak = Math.max(peak, Math.abs(L[i]), Math.abs(R[i]));
  }
  const norm = 0.89 / (peak || 1);
  const out = Buffer.alloc(44 + N * 4);
  out.write('RIFF', 0); out.writeUInt32LE(36 + N * 4, 4); out.write('WAVE', 8);
  out.write('fmt ', 12); out.writeUInt32LE(16, 16); out.writeUInt16LE(1, 20); out.writeUInt16LE(2, 22);
  out.writeUInt32LE(RATE, 24); out.writeUInt32LE(RATE * 4, 28); out.writeUInt16LE(4, 32); out.writeUInt16LE(16, 34);
  out.write('data', 36); out.writeUInt32LE(N * 4, 40);
  for (let i = 0; i < N; i++) {
    out.writeInt16LE(Math.round(Math.max(-1, Math.min(1, L[i] * norm)) * 32767), 44 + i * 4);
    out.writeInt16LE(Math.round(Math.max(-1, Math.min(1, R[i] * norm)) * 32767), 46 + i * 4);
  }
  fs.writeFileSync(file, out);
}

if (require.main === module) {
  const style = process.argv[2] && !process.argv[2].startsWith('--') ? process.argv[2] : 'news';
  if (!STYLES[style]) { console.error(`styles: ${Object.keys(STYLES).join(', ')}`); process.exit(1); }
  STYLES[style]();
  reverb(RL, L, 0.28);
  reverb(RR, R, 0.28);
  const file = path.join(BRAND, `music-${style}.wav`);
  writeWav(file);
  if (process.argv.includes('--use')) fs.copyFileSync(file, path.join(BRAND, 'story-music.wav'));
  console.log(`music: ${file}${process.argv.includes('--use') ? ' (now used for the stories)' : ''}`);
}

module.exports = { SLIDE, STYLES: Object.keys(STYLES) };
