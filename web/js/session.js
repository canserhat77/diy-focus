import { RATE } from './protocol.js';

export const REST_SECONDS = 30;
const SD_FLOOR = 0.3;
const A_RECENTER = 1 - Math.exp(-1 / (RATE * 120));
const A_LEVEL = 1 - Math.exp(-1 / (RATE * 1.0));

// Rest establishes your own baseline, then training compares against it.
// Only valid samples advance the clock, so movement pauses the session.
export class Session {
  constructor(trainSeconds, restSeconds = REST_SECONDS) {
    this.trainN = trainSeconds * RATE; this.restN = restSeconds * RATE;
    this.phase = 'rest'; this.n = 0; this.rest = []; this.level = 0.5;
    this.rows = []; this.above = 0; this.sum = 0; this.invalid = 0;
  }

  push(p) {
    if (this.phase === 'done') return;
    if (!p.valid) { this.invalid++; return; }
    this.n++;
    if (this.phase === 'rest') {
      this.rest.push(p.ox);
      if (this.n >= this.restN) this.#endRest();
      return;
    }
    const z = (p.ox - this.base) / this.sd;
    // Slow recentering: heat and sensor settling drift over minutes and are not focus.
    this.base += A_RECENTER * (p.ox - this.base);
    const target = Math.min(1, Math.max(0, 0.5 + z / 6));
    this.level += A_LEVEL * (target - this.level);
    this.sum += this.level;
    if (z > 0) this.above++;
    if (this.n % 5 === 0) this.rows.push({ t: this.n / RATE, hbo: p.hbo, hbr: p.hbr, z, level: this.level });
    if (this.n >= this.trainN) this.phase = 'done';
  }

  #endRest() {
    const y = this.rest, n = y.length, mx = (n - 1) / 2;
    const my = y.reduce((a, b) => a + b, 0) / n;
    let sxy = 0, sxx = 0;
    y.forEach((v, i) => { sxy += (i - mx) * (v - my); sxx += (i - mx) ** 2; });
    const slope = sxx ? sxy / sxx : 0;
    const varr = y.reduce((a, v, i) => a + (v - my - slope * (i - mx)) ** 2, 0) / n;
    this.sd = Math.max(Math.sqrt(varr), SD_FLOOR);
    this.base = my + slope * mx;  // the trend's value now, at the end of rest
    this.phase = 'train'; this.n = 0;
  }

  get remaining() { return Math.max(0, ((this.phase === 'rest' ? this.restN : this.trainN) - this.n) / RATE); }

  summary() {
    const n = this.phase === 'rest' ? 0 : this.n;
    return {
      seconds: Math.round(n / RATE),
      score: n ? Math.round(100 * this.sum / n) : 0,
      abovePct: n ? Math.round(100 * this.above / n) : 0,
      pausedSeconds: Math.round(this.invalid / RATE),
    };
  }
}
