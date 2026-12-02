import { RATE } from './protocol.js';

const mean = a => a.reduce((x, y) => x + y, 0) / a.length;

// Focus: settle for a minute to get a baseline, then one continuous focus period with the
// lake as feedback, like the first version. There are no rest blocks, so nothing can be
// tested: the result is a game score, not a focus measurement. Movement pauses the clock.
export const SETTLE = 60;
const SD_FLOOR = 0.3;
const A_RECENTER = 1 - Math.exp(-1 / (RATE * 120));  // follow drift over a few minutes
const A_LEVEL = 1 - Math.exp(-1 / RATE);

export class PracticeSession {
  mode = 'practice'; block = -1; level = 0.5;
  constructor(seconds) {
    this.focusN = seconds * RATE; this.phase = 'settle'; this.n = 0; this.base = [];
    this.rows = []; this.sum = 0; this.gathered = 0; this.invalid = 0;
  }

  push(p) {
    if (this.phase === 'done') return;
    if (!p.valid) { this.invalid++; return; }
    this.n++;
    if (this.phase === 'settle') {
      this.base.push(p.ox);
      if (this.n >= SETTLE * RATE) this.#baseline();
      return;
    }
    const z = (p.ox - this.mid) / this.sd;
    this.mid += A_RECENTER * (p.ox - this.mid);
    this.level += A_LEVEL * (Math.min(1, Math.max(0, 0.5 + z / 6)) - this.level);
    this.sum += this.level;
    if (this.level > 0.6) this.gathered++;
    if (this.n % 5 === 0) this.rows.push({ t: this.n / RATE, ox: p.ox });
    if (this.n >= this.focusN) this.phase = 'done';
  }

  // Line fit over the settle minute: the baseline is where that line ends, so a drift
  // already under way doesn't count as change.
  #baseline() {
    const y = this.base, n = y.length, mx = (n - 1) / 2, my = mean(y);
    let sxy = 0, sxx = 0;
    y.forEach((v, i) => { sxy += (i - mx) * (v - my); sxx += (i - mx) ** 2; });
    const slope = sxy / sxx;
    this.sd = Math.max(Math.sqrt(y.reduce((a, v, i) => a + (v - my - slope * (i - mx)) ** 2, 0) / n), SD_FLOOR);
    this.mid = my + slope * mx;
    this.phase = 'focus'; this.block = 0; this.n = 0;
  }

  get remaining() { return Math.max(0, ((this.phase === 'settle' ? SETTLE * RATE : this.focusN) - this.n) / RATE); }

  summary() {
    const n = this.phase === 'settle' ? 0 : this.n;
    return {
      mode: this.mode, seconds: Math.round(n / RATE), pausedSeconds: Math.round(this.invalid / RATE),
      gathered: n ? Math.round(100 * this.gathered / n) : 0, done: this.phase === 'done',
    };
  }
}

// Breathing: a minute of normal breathing for comparison, then paced breathing. Each heartbeat
// gives an instant heart rate; the part of it that rises and falls at the breathing rhythm is
// the "swing". Slow breathing normally makes it much larger than normal breathing does.
export const BASELINE = 60, INHALE = 0.4;

// Breath guide, 0 (empty) to 1 (full), at time t seconds into paced breathing.
export function pacer(t, period) {
  const u = ((t / period) % 1 + 1) % 1;
  return u < INHALE ? (1 - Math.cos(Math.PI * u / INHALE)) / 2 : (1 + Math.cos(Math.PI * (u - INHALE) / (1 - INHALE))) / 2;
}

// Fits bpm = a + b sin + c cos at the breathing frequency (least squares, uneven beat times).
// swing: peak-to-trough of that wave, in bpm. follow: share of the heart-rate variance it explains.
export function breathFit(beats, period) {
  if (beats.length < 8) return null;
  const w = 2 * Math.PI / period, X = beats.map(b => [1, Math.sin(w * b.t), Math.cos(w * b.t)]), y = beats.map(b => b.bpm);
  const A = [0, 1, 2].map(i => [0, 1, 2].map(j => X.reduce((s, x) => s + x[i] * x[j], 0)));
  const v = [0, 1, 2].map(i => X.reduce((s, x, k) => s + x[i] * y[k], 0));
  const c = solve3(A, v);
  if (!c) return null;
  const m = mean(y), tot = y.reduce((s, q) => s + (q - m) ** 2, 0);
  const res = y.reduce((s, q, k) => s + (q - c[0] - c[1] * X[k][1] - c[2] * X[k][2]) ** 2, 0);
  return { bpm: c[0], swing: 2 * Math.hypot(c[1], c[2]), follow: tot ? Math.max(0, 1 - res / tot) : 0 };
}

function solve3(A, b) {
  const M = A.map((r, i) => [...r, b[i]]);
  for (let i = 0; i < 3; i++) {
    let p = i;
    for (let r = i + 1; r < 3; r++) if (Math.abs(M[r][i]) > Math.abs(M[p][i])) p = r;
    if (Math.abs(M[p][i]) < 1e-9) return null;
    [M[i], M[p]] = [M[p], M[i]];
    for (let r = 0; r < 3; r++) if (r !== i) { const f = M[r][i] / M[i][i]; for (let k = i; k < 4; k++) M[r][k] -= f * M[i][k]; }
  }
  return M.map((r, i) => r[3] / r[i]);
}

const SWING_FULL = 12;  // bpm of swing that gathers every firefly

// The clock runs on sample time (gaps included), so the guide never stops for movement.
export class BreathSession {
  mode = 'breathing'; level = 0.3;
  constructor(seconds, breathsPerMin) {
    this.period = 60 / breathsPerMin; this.total = BASELINE + seconds;
    this.t0 = null; this.t = 0; this.phase = 'baseline'; this.block = -1;
    this.beats = []; this.rejected = 0; this.rows = []; this.lastRow = -1;
  }

  // Seconds into paced breathing (negative during the baseline).
  get paced() { return this.t - BASELINE; }
  get breath() { return this.phase === 'breathe' ? pacer(this.paced, this.period) : null; }

  push(p, index) {
    if (this.phase === 'done') return;
    this.t0 ??= index / RATE;
    this.t = index / RATE - this.t0;
    if (this.t >= BASELINE && this.phase === 'baseline') { this.phase = 'breathe'; this.block = 0; }
    if (this.t >= this.total) this.phase = 'done';
  }

  beat(b, ok) {
    if (this.t0 === null || this.phase === 'done') return;
    if (!ok) { this.rejected++; return; }
    const t = b.t - this.t0, bpm = 60 / b.ibi;
    this.beats.push({ t: t - b.ibi / 2, bpm });  // an interval belongs to its middle
    this.rows.push({ t, bpm, pace: t >= BASELINE ? pacer(t - BASELINE, this.period) : null });
    if (t >= BASELINE) {
      const f = breathFit(this.beats.filter(x => x.t > t - 2 * this.period), this.period);
      if (f) this.level = Math.min(1, f.swing / SWING_FULL);
    }
  }

  get remaining() { return Math.max(0, (this.phase === 'baseline' ? BASELINE : this.total) - this.t); }

  summary() {
    const base = this.beats.filter(b => b.t < BASELINE), paced = this.beats.filter(b => b.t >= BASELINE);
    const fb = breathFit(base, this.period), fp = breathFit(paced, this.period);
    return {
      mode: this.mode, seconds: Math.round(Math.max(0, Math.min(this.t, this.total) - BASELINE)), done: this.phase === 'done',
      pace: +(60 / this.period).toFixed(1), beats: this.beats.length, rejected: this.rejected,
      bpm: fp?.bpm ?? null, swing: fp?.swing ?? null, follow: fp?.follow ?? null, baseSwing: fb?.swing ?? null,
      // Coverage: missing beats (movement, poor contact) make the numbers less trustworthy.
      coverage: fp ? Math.min(1, paced.length / ((Math.min(this.t, this.total) - BASELINE) * fp.bpm / 60)) : 0,
    };
  }
}
