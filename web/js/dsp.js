import { FLAG, RATE } from './protocol.js';

// Extinction coefficients, cm^-1/M, base 10 (Prahl): [HbO2, Hb]
const E_RED = [319.6, 3226.56];   // 660 nm
const E_IR = [1154, 726.44];      // 880 nm
const DET = E_RED[0] * E_IR[1] - E_RED[1] * E_IR[0];
const SCALE = 1e6;
const JUMP = 0.015;               // OD step between samples that no pulse can make
const HOLD = Math.round(1.5 * RATE);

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
    this.hold = HOLD; this.reason = 'settling'; this.ac = [];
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
    else if (prev && Math.max(Math.abs(odR - prev.odR), Math.abs(odI - prev.odI)) > JUMP) bad = 'movement';
    if (bad) { this.hold = HOLD; this.reason = bad; this.ac = []; this.ref = null; }
    if (this.hold > 0) { this.hold--; return { valid: false, reason: this.reason }; }

    this.#pulse(odI);
    if (!this.lp) this.lp = [0, 0, 0, 0];
    if (!this.ref) {
      // Splice: continue from the level before the artifact instead of jumping.
      this.ref = [odR - this.lp[1], odI - this.lp[3]];
    }
    const L = this.lp;
    L[0] += A * (odR - this.ref[0] - L[0]); L[1] += A * (L[0] - L[1]);
    L[2] += A * (odI - this.ref[1] - L[2]); L[3] += A * (L[2] - L[3]);
    const { hbo, hbr } = toHb(L[1], L[3]);
    return { valid: true, reason: null, hbo, hbr, ox: hbo - hbr };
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
