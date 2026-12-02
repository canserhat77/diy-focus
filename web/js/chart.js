// Canvas line chart with one shared y axis and a hover crosshair.
export class LineChart {
  constructor(canvas, series, { fmtX, gap = 1 }) {
    Object.assign(this, { c: canvas, g: canvas.getContext('2d'), series, fmtX, gap, rows: [], hover: null });
    canvas.addEventListener('pointermove', e => { this.hover = e.offsetX; this.draw(); });
    canvas.addEventListener('pointerleave', () => { this.hover = null; this.draw(); });
    new ResizeObserver(() => this.draw()).observe(canvas);
  }
  set(rows) { this.rows = rows; this.draw(); }
  draw() {
    const { c, g, rows, series } = this, w = c.clientWidth, h = c.clientHeight, d = devicePixelRatio || 1;
    if (!w) return;
    c.width = Math.round(w * d); c.height = Math.round(h * d); g.setTransform(d, 0, 0, d, 0, 0);
    if (rows.length < 2) return;
    const L = 44, R = w - 52, T = 10, B = h - 22;
    let lo = Infinity, hi = -Infinity;
    const ok = v => Number.isFinite(v);  // missing values leave a gap
    for (const r of rows) for (const s of series) if (ok(r[s.key])) { lo = Math.min(lo, r[s.key]); hi = Math.max(hi, r[s.key]); }
    if (lo > hi) return;
    const pad = Math.max((hi - lo) * 0.1, 0.5); lo -= pad; hi += pad;
    const t0 = rows[0].t, t1 = rows.at(-1).t || 1;
    const X = t => L + (t - t0) / (t1 - t0 || 1) * (R - L), Y = v => B - (v - lo) / (hi - lo) * (B - T);
    g.font = '11px system-ui'; g.fillStyle = '#9c9c9c'; g.lineWidth = 1; g.strokeStyle = '#2c333d'; g.textBaseline = 'middle';
    for (let i = 0; i <= 3; i++) {
      const v = lo + (hi - lo) * i / 3;
      g.beginPath(); g.moveTo(L, Y(v)); g.lineTo(R, Y(v)); g.stroke();
      g.textAlign = 'right'; g.fillText(v.toFixed(1), L - 6, Y(v));
    }
    g.textAlign = 'left'; g.fillText(this.fmtX(t0), L, h - 8);
    g.textAlign = 'right'; g.fillText(this.fmtX(t1), R, h - 8);
    const lastOf = k => rows.findLast(r => ok(r[k]))?.[k], ends = series.map(s => ok(lastOf(s.key)) ? Y(lastOf(s.key)) : null);
    if (ends.length === 2 && ends[0] !== null && ends[1] !== null && Math.abs(ends[0] - ends[1]) < 13) {
      const m = (ends[0] + ends[1]) / 2, up = ends[0] <= ends[1] ? 0 : 1; ends[up] = m - 7; ends[1 - up] = m + 7;
    }
    series.forEach((s, i) => {
      g.strokeStyle = s.color; g.lineWidth = 2; g.lineJoin = 'round'; g.beginPath();
      let prev = null;
      for (const r of rows) {
        if (!ok(r[s.key])) { prev = null; continue; }
        if (prev === null || r.t - prev > this.gap) g.moveTo(X(r.t), Y(r[s.key])); else g.lineTo(X(r.t), Y(r[s.key]));
        prev = r.t;
      }
      g.stroke();
      if (ends[i] !== null) { g.fillStyle = '#efefef'; g.textAlign = 'left'; g.fillText(s.label, R + 6, ends[i]); }
    });
    if (this.hover !== null && this.hover >= L && this.hover <= R) {
      const t = t0 + (this.hover - L) / (R - L) * (t1 - t0);
      const r = rows.reduce((a, b) => Math.abs(b.t - t) < Math.abs(a.t - t) ? b : a);
      const shown = series.filter(s => ok(r[s.key]) && !s.hideValue);
      const x = X(r.t), text = [this.fmtX(r.t), ...shown.map(s => `${s.label} ${r[s.key].toFixed(1)}`)].join('  ');
      g.strokeStyle = '#9c9c9c'; g.lineWidth = 1; g.beginPath(); g.moveTo(x, T); g.lineTo(x, B); g.stroke();
      for (const s of series.filter(s => ok(r[s.key]))) { g.fillStyle = s.color; g.beginPath(); g.arc(x, Y(r[s.key]), 4, 0, 7); g.fill(); }
      const tw = g.measureText(text).width + 12, tx = Math.min(Math.max(x - tw / 2, L), R - tw);
      g.fillStyle = '#2c333d'; g.fillRect(tx, T, tw, 20); g.fillStyle = '#efefef'; g.textAlign = 'left'; g.fillText(text, tx + 6, T + 10);
    }
  }
}
