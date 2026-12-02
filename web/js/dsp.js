import { FLAG, RATE } from './protocol.js';

// Extinction coefficients, cm^-1/M, base 10 (Prahl): [HbO2, Hb]
const E_RED = [319.6, 3226.56];   // 660 nm
const E_IR = [1154, 726.44];      // 880 nm
const DET = E_RED[0] * E_IR[1] - E_RED[1] * E_IR[0];
const SCALE = 1e6;
// Movement: the OD range over 1 s is far above what is usual for this wearer. Measured on a
// real recording: settled at most 0.001, visible bumps 0.004-0.006.
const RANGE_FLOOR = 0.0015, RANGE_FACTOR = 4, RANGE_MAX = 0.015;
const HOLD = Math.round(1.5 * RATE);
const SETTLE_TOL = 0.0004;        // OD change between 1 s means, 2 s apart, that counts as settled
const SETTLE_MAX = 15 * RATE;     // give up waiting after this

// Modified Beer-Lambert law. Path length is unknown, so results are relative units.
export function toHb(odRed, odIr) {
  return {
    hbo: SCALE * (E_IR[1] * odRed - E_RED[1] * odIr) / DET,
    hbr: SCALE * (E_RED[0] * odIr - E_IR[0] * odRed) / DET,
  };
}

const alpha = tau => 1 - Math.exp(-1 / (RATE * tau));
const A = alpha(1.5);

export class Processor {
  constructor() { this.reset(); }

  reset() {
    this.ref = null; this.last = null; this.lp = null;
    this.hold = HOLD; this.wait = SETTLE_MAX; this.hist = [];
    this.reason = 'settling'; this.ac = [];
    this.win = []; this.ranges = []; this.count = 0;
  }

  // Returns {valid, reason, hbo, hbr, ox}. ox = HbO - HbR, smoothed to remove the pulse.
  push({ index, flags, red, ir }) {
    const odR = -Math.log10(Math.max(red, 1)), odI = -Math.log10(Math.max(ir, 1));
    const prev = this.last;
    this.last = { index, odR, odI };
    if (flags & FLAG.calibrating) { this.reset(); return { valid: false, reason: 'calibrating' }; }

    let bad = null;
    if (!(flags & FLAG.contact)) bad = 'no contact';
    else if (flags & FLAG.saturated) bad = 'too bright';
    else if (prev && index !== prev.index + 1) bad = 'lost data';
    if (bad) this.win = [];
    else if (this.#moved(odR, odI)) bad = 'movement';
    if (bad) { this.hold = HOLD; this.wait = SETTLE_MAX; this.hist = []; this.reason = bad; this.ac = []; this.lp = null; }
    if (this.hold > 0) { this.hold--; return { valid: false, reason: this.reason }; }

    // After an artifact the signal recovers slowly. Wait until it is level, then continue at
    // the true level: pretending nothing changed would turn the recovery into a false step.
    if (!this.lp) {
      this.hist.push([odR, odI]);
      if (this.hist.length > 3 * RATE) this.hist.shift();
      const avg = (a, k) => a.reduce((s, x) => s + x[k], 0) / a.length;
      const first = this.hist.slice(0, RATE), end = this.hist.slice(-RATE);
      const change = Math.max(...[0, 1].map(k => Math.abs(avg(first, k) - avg(end, k))));
      const settled = this.hist.length === 3 * RATE && change < SETTLE_TOL;
      if (!settled && this.wait-- > 0) return { valid: false, reason: 'settling' };
      const now = [avg(end, 0), avg(end, 1)];
      this.ref ??= now;
      const [a, b] = [now[0] - this.ref[0], now[1] - this.ref[1]];
      this.lp = [a, a, b, b];
    }
    this.#pulse(odI);
    const L = this.lp;
    L[0] += A * (odR - this.ref[0] - L[0]); L[1] += A * (L[0] - L[1]);
    L[2] += A * (odI - this.ref[1] - L[2]); L[3] += A * (L[2] - L[3]);
    const { hbo, hbr } = toHb(L[1], L[3]);
    return { valid: true, reason: null, hbo, hbr, ox: hbo - hbr };
  }

  // Threshold adapts to the pulse size (a fingertip pulse is larger than a forehead one).
  #moved(r, i) {
    this.win.push([r, i]);
    if (this.win.length > RATE) this.win.shift();
    const range = k => Math.max(...this.win.map(x => x[k])) - Math.min(...this.win.map(x => x[k]));
    const now = Math.max(range(0), range(1));
    if (this.win.length === RATE && ++this.count % 5 === 0) {
      this.ranges.push(now);
      if (this.ranges.length > 50) this.ranges.shift();  // 10 s
    }
    const sorted = [...this.ranges].sort((a, b) => a - b);
    const usual = sorted.length >= 10 ? sorted[sorted.length >> 1] : 0;
    const limit = sorted.length >= 10 ? Math.min(RANGE_MAX, Math.max(RANGE_FLOOR, RANGE_FACTOR * usual)) : RANGE_MAX;
    return now > limit;
  }

  #pulse(od) {
    this.ac.push(od);
    if (this.ac.length > 8 * RATE) this.ac.shift();
  }

  // Beats/min by autocorrelation, or null when there is no clear pulse.
  pulse() {
    const x = this.ac, n = x.length;
    if (n < 6 * RATE) return null;
    const w = RATE;  // remove slow drift with a 1 s moving average
    const pre = [0];
    for (const v of x) pre.push(pre.at(-1) + v);
    const y = [];
    for (let i = 0; i < n; i++) {
      const a = Math.max(0, i - (w >> 1)), b = Math.min(n, i + (w >> 1) + 1);
      y.push(x[i] - (pre[b] - pre[a]) / (b - a));
    }
    const corr = lag => {
      let s = 0, p = 0, q = 0;
      for (let i = lag; i < n; i++) { s += y[i] * y[i - lag]; p += y[i] ** 2; q += y[i - lag] ** 2; }
      return s / Math.sqrt(p * q || 1);
    };
    // First strong local peak: later ones are multiples of the period.
    let best = null;
    const c = new Map();
    const at = l => { if (!c.has(l)) c.set(l, corr(l)); return c.get(l); };
    for (let l = Math.floor(RATE * 60 / 160); l <= Math.ceil(RATE * 60 / 42); l++) {
      if (at(l) > at(l - 1) && at(l) >= at(l + 1) && at(l) > 0.45 && (!best || at(l) > at(best) + 0.1)) best = l;
    }
    if (!best) return null;
    const [p, q, r] = [at(best - 1), at(best), at(best + 1)];
    return 60 * RATE / (best + (p - r) / (2 * (p - 2 * q + r) || 1));
  }
}

// Averages groups of `factor` raw samples into one, as the sensor itself did in firmware v1.
// An incomplete group (lost data) is dropped, so the processor sees the gap.
export class Decimator {
  constructor(factor) { this.factor = factor; this.group = []; }
  push(s) {
    const k = Math.floor(s.index / this.factor);
    if (this.group.length && Math.floor(this.group[0].index / this.factor) !== k) this.group = [];
    this.group.push(s);
    if (this.group.length < this.factor) return null;
    const g = this.group, ok = FLAG.contact;
    this.group = [];
    return {
      index: k,
      flags: (g.every(x => x.flags & ok) ? ok : 0) | g.reduce((f, x) => f | (x.flags & ~ok), 0),
      red: g.reduce((a, x) => a + x.red, 0) / g.length,
      ir: g.reduce((a, x) => a + x.ir, 0) / g.length,
    };
  }
}

const BEAT_MIN = 0.33, BEAT_MAX = 1.6;  // seconds between beats: 180 to 37 bpm
const BEAT_JUMP = 0.3;                  // an interval this far from recent ones is rejected

// Times each heartbeat at the steepest rise of the pulse (more absorption = more blood), with
// sub-sample interpolation. Returns {t, ibi} for each accepted beat, t in seconds of the
// sample clock. Intervals that jump suspiciously (a missed or extra beat) are dropped.
export class Beats {
  constructor(rate) {
    this.rate = rate; this.m = Math.max(1, Math.round(rate * 0.04));  // samples per 40 ms
    this.peaks = []; this.reset();
  }

  reset() { this.buf = []; this.prev = null; this.run = null; this.lastD = null; this.lastT = null; this.ibis = []; this.rejects = 0; }

  push({ index, red, ir, flags }) {
    const ok = (flags & FLAG.contact) && !(flags & (FLAG.saturated | FLAG.calibrating));
    if (!ok || (this.prev !== null && index !== this.prev + 1)) { this.reset(); this.prev = ok ? index : null; return null; }
    this.prev = index;
    const b = this.buf;
    b.push(-Math.log10(Math.max(red, 1)) - Math.log10(Math.max(ir, 1)));
    const m = this.m;
    if (b.length > 2 * m) b.shift();
    if (b.length < 2 * m) return null;
    // Rise between two 40 ms averages: averaging first keeps 100 Hz no noisier than 25 Hz.
    let d = 0;
    for (let i = 0; i < m; i++) d += b[m + i] - b[i];
    d /= m * m;
    // Threshold: a fraction of recent beat slopes, but never above what the last 3 s
    // contained, so one big movement can't lock beats out.
    this.learn = (this.learn ?? []).concat(d).slice(-3 * this.rate);
    const recent = Math.max(...this.learn);
    const ref = this.peaks.length >= 3 ? Math.min(median(this.peaks), recent) : recent;
    const limit = 0.4 * ref;
    const before = this.lastD; this.lastD = [index, d];
    if (d > limit && limit > 0) {
      if (!this.run) this.run = before ? [before] : [];  // neighbours below the limit help interpolate
      this.run.push([index, d]);
      return null;
    }
    if (!this.run) return null;
    const run = this.run; this.run = null; run.push([index, d]);
    if (this.learn.length < 3 * this.rate) return null;
    let k = 0;
    run.forEach((x, i) => { if (x[1] > run[k][1]) k = i; });
    const [p, q, r] = [run[k - 1]?.[1] ?? run[k][1], run[k][1], run[k + 1]?.[1] ?? run[k][1]];
    const t = (run[k][0] + (p - r) / (2 * (p - 2 * q + r) || 1)) / this.rate;
    if (this.lastT !== null && t - this.lastT < BEAT_MIN) return null;  // a wiggle on the same upstroke
    this.peaks.push(q); if (this.peaks.length > 8) this.peaks.shift();
    const ibi = this.lastT === null ? null : t - this.lastT;
    this.lastT = t;
    if (ibi === null || ibi > BEAT_MAX) return null;
    const usual = this.ibis.length >= 3 ? median(this.ibis) : null;
    if (usual && Math.abs(ibi - usual) > BEAT_JUMP * usual) {
      if (++this.rejects < 4) return null;
      this.ibis = [];  // the rate really changed
    }
    this.rejects = 0;
    this.ibis.push(ibi); if (this.ibis.length > 7) this.ibis.shift();
    return { t, ibi };
  }
}

// A beat counts only when the slower autocorrelation check also sees a clear pulse at a
// similar rate. Noise produces "beats" too, but not a steady rhythm.
export function beatOk(b, proc) {
  const bpm = proc.pulse();
  return !!bpm && Math.abs(60 / b.ibi - bpm) < 0.35 * bpm;
}

function median(a) { const s = [...a].sort((x, y) => x - y); return s[s.length >> 1]; }
