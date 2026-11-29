import { RATE } from './protocol.js';

// Block design: warm-up, then rest, focus, rest, ... ending on rest. Each focus block is
// compared with the rest blocks before and after it, interpolated in
// time, so a steady drift cancels. Block lengths are shuffled: with a fixed rhythm, a slow
// body oscillation near the cycle length would look exactly like focus. Only valid samples advance the clock: movement pauses it.
// Warm-up lasts at least WARMUP and ends once drift is below CALM (units/minute), or at WARMUP_MAX.
export const WARMUP = 120, WARMUP_MAX = 300, CALM = 1, BLOCK = 20, SPREAD = 10, SKIP = 5;  // seconds; SKIP lets blood flow respond
const A_LEVEL = 1 - Math.exp(-1 / RATE);
const NOISE_FLOOR = 0.05;
const STEP = 5;                   // analysis runs on every 5th sample (5 Hz)
const SHUFFLES = 999;

const mean = a => a.reduce((x, y) => x + y, 0) / a.length;
const sd = a => { const m = mean(a); return Math.sqrt(a.reduce((x, y) => x + (y - m) ** 2, 0) / (a.length - 1)); };

export class Session {
  constructor(cycles, { mode = 'train', random = Math.random } = {}) {
    this.mode = mode; this.cycles = cycles; this.total = 2 * cycles + 1;
    this.random = random;
    this.lengths = shuffle(makeLengths(this.total), random);
    this.phase = 'warmup'; this.block = -1; this.n = 0; this.buf = [];
    this.sec = []; this.acc = []; this.blocks = []; this.rows = []; this.level = 0.5; this.valid = 0; this.invalid = 0;
  }

  push(p) {
    if (this.phase === 'done') return;
    if (!p.valid) { if (this.phase !== 'warmup') this.invalid++; return; }
    this.n++;
    if (this.phase === 'warmup') {
      this.#warm(p.ox);
      return;
    }
    this.valid++;
    if (this.valid % STEP === 0) this.rows.push({ t: this.valid / RATE, ox: p.ox });
    if (this.n > SKIP * RATE) this.buf.push(p.ox);
    if (this.phase === 'focus') this.#feedback(p.ox);
    if (this.n >= this.lengths[this.block]) {
      this.blocks.push({ mean: mean(this.buf), sd: sd(this.buf), t: (this.valid - this.buf.length / 2) / RATE });
      this.#next();
    }
  }

  #warm(ox) {
    this.acc.push(ox);
    if (this.acc.length < RATE) return;
    this.sec.push(mean(this.acc)); this.acc = [];
    const s = this.sec, perMin = Math.abs(mean(s.slice(-10)) - mean(s.slice(-40, -30))) * 2;
    if (s.length >= WARMUP_MAX || (s.length >= WARMUP && perMin < CALM)) this.#next();
  }

  #next() {
    this.block++; this.n = 0; this.buf = []; this.level = 0.5;
    this.phase = this.block >= this.total ? 'done' : this.block % 2 ? 'focus' : 'rest';
  }

  // Live feedback can't see the future, so it extrapolates from past rest blocks.
  // It is a rough guide; the result is computed afterwards from both sides.
  #feedback(ox) {
    const b = this.blocks, last = b.at(-1), prev = b.at(-3);
    const slope = prev ? (last.mean - prev.mean) / (last.t - prev.t) : 0;
    const age = this.valid / RATE - last.t;
    const z = (ox - last.mean - slope * age) / Math.max(last.sd, NOISE_FLOOR);
    this.level += A_LEVEL * (Math.min(1, Math.max(0, 0.5 + z / 6)) - this.level);
  }

  get totalRemaining() {
    return this.remaining + this.lengths.slice(this.block + 1).reduce((a, n) => a + n, 0) / RATE;
  }

  get remaining() {
    return this.phase === 'done' ? 0 : Math.max(0, (this.phase === 'warmup' ? (this.n < WARMUP * RATE ? WARMUP : WARMUP_MAX) : this.lengths[this.block] / RATE) - this.n / RATE);
  }

  summary() {
    return analyse(this.rows.map(r => r.ox), this.lengths, { mode: this.mode, done: this.phase === 'done',
      validN: this.valid, invalidN: this.invalid, random: this.random });
  }
}

// Evenly spread lengths around BLOCK, so the total time is always the same.
export function makeLengths(total) {
  return Array.from({ length: total }, (_, i) =>
    STEP * Math.round((BLOCK - SPREAD + 2 * SPREAD * i / (total - 1)) * RATE / STEP));
}

function shuffle(a, random) {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// Mean and time of each block after the skip, using a running sum for speed.
function blockStats(sum, lengths) {
  let start = 0;
  return lengths.map(n => {
    const a = start + SKIP * RATE / STEP, b = start + n / STEP;
    start = b;
    return { mean: (sum[b] - sum[a]) / (b - a), t: (a + b) / 2, a, b };
  });
}

function blockEffects(b) {
  const out = [];
  for (let i = 1; i < b.length - 1; i += 2) {
    const p = b[i - 1], q = b[i + 1], w = (b[i].t - p.t) / (q.t - p.t);
    out.push(b[i].mean - (p.mean * (1 - w) + q.mean * w));
  }
  return out;
}

// Removes everything slower than CUTOFF seconds (cosine basis plus a line). It never looks at
// the block schedule, so the randomization test stays valid.
const CUTOFF = 128;
export function detrend(y) {
  const n = y.length, K = Math.floor(2 * n * STEP / RATE / CUTOFF), basis = [];
  const raw = [Array(n).fill(1), y.map((_, i) => i / n - 0.5)];
  for (let k = 1; k <= K; k++) raw.push(y.map((_, i) => Math.cos(Math.PI * k * (i + 0.5) / n)));
  const dot = (a, b) => a.reduce((s, v, i) => s + v * b[i], 0);
  for (const v of raw) {  // Gram-Schmidt
    for (const u of basis) { const d = dot(v, u); v.forEach((x, i) => { v[i] = x - d * u[i]; }); }
    const len = Math.sqrt(dot(v, v));
    if (len > 1e-6) basis.push(v.map(x => x / len));
  }
  const res = [...y];
  for (const u of basis) { const d = dot(res, u); u.forEach((x, i) => { res[i] -= d * x; }); }
  return res;
}

// ox: the 5 Hz signal of all blocks. Significance comes from a randomization test: the same
// recording is rescored with other shuffled schedules it could equally have been given. That
// holds for any signal unrelated to the schedule (drift, pulse, slow rhythms), at 5% error.
export function analyse(raw, lengths, { mode = 'train', done = true, validN = 0, invalidN = 0, random = Math.random } = {}) {
  const out = { mode, seconds: Math.round(validN / RATE), pausedSeconds: Math.round(invalidN / RATE), effects: [], score: null, verdict: 'unreliable' };
  if (!done) return { ...out, reason: 'the session was stopped early' };
  if (invalidN > 0.3 * (validN + invalidN)) return { ...out, reason: 'too much movement or lost contact' };

  const ox = detrend(raw), sum = [0];
  for (const v of ox) sum.push(sum.at(-1) + v);
  const blocks = blockStats(sum, lengths), rest = blocks.filter((_, i) => i % 2 === 0);
  const effects = blockEffects(blocks), m = mean(effects);
  const noise = Math.max(mean(rest.map(r => sd(ox.slice(r.a, r.b)))), NOISE_FLOOR);
  // Reported as a warning only: the test below is valid with drift, just less sensitive.
  const edge = Math.min(25, raw.length >> 2);
  const drift = Math.abs(mean(raw.slice(-edge)) - mean(raw.slice(0, edge)));
  Object.assign(out, { effects, effect: m, noise, drift, drifting: drift > 10 * noise });

  let extreme = 1;
  const other = [...lengths];
  for (let k = 0; k < SHUFFLES; k++) {
    if (Math.abs(mean(blockEffects(blockStats(sum, shuffle(other, random))))) >= Math.abs(m)) extreme++;
  }
  out.p = extreme / (SHUFFLES + 1);
  out.verdict = out.p > 0.05 ? 'no clear difference' : m > 0 ? 'higher during focus' : 'lower during focus';
  // 50 = same as rest. A number for a difference that isn't there would be noise.
  if (out.p <= 0.05) out.score = Math.round(Math.min(100, Math.max(0, 50 + 25 * m / noise)));
  return out;
}
