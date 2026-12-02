// Feedback scene: fireflies gather into a ring above a lake as the level rises.
// Visual only; `level` is 0..1. `breath` (a function returning 0..1, or null) makes the ring
// grow and shrink as a breathing guide.
export class Lake {
  constructor(canvas) {
    this.c = canvas; this.g = canvas.getContext('2d'); this.level = 0; this.shown = 0; this.paused = false; this.breath = null;
    this.flies = Array.from({ length: 70 }, (_, i) => ({
      a: i / 70 * 2 * Math.PI, s: 0.2 + Math.random() * 0.5, p: Math.random() * 6.28,
      x: Math.random(), y: Math.random() * 0.55, r: 1 + Math.random() * 1.6,
    }));
    const frame = t => { this.draw(t / 1000); requestAnimationFrame(frame); };
    requestAnimationFrame(frame);
  }
  draw(t) {
    const { c, g } = this, w = c.clientWidth, h = c.clientHeight, d = devicePixelRatio || 1;
    if (!w) return;
    if (c.width !== Math.round(w * d) || c.height !== Math.round(h * d)) { c.width = Math.round(w * d); c.height = Math.round(h * d); }
    g.setTransform(d, 0, 0, d, 0, 0);
    this.shown += (this.level - this.shown) * 0.05;
    const v = this.shown, shore = h * 0.66;
    const sky = g.createLinearGradient(0, 0, 0, shore);
    sky.addColorStop(0, '#0d1526'); sky.addColorStop(1, `hsl(${200 - 20 * v} 40% ${14 + 10 * v}%)`);
    g.fillStyle = sky; g.fillRect(0, 0, w, shore);
    const water = g.createLinearGradient(0, shore, 0, h);
    water.addColorStop(0, `hsl(195 40% ${13 + 8 * v}%)`); water.addColorStop(1, '#08101c');
    g.fillStyle = water; g.fillRect(0, shore, w, h - shore);

    const b = this.breath?.();
    const R = Math.min(w * 0.3, h * 0.24) * (b == null ? 1 : 0.45 + 0.65 * b), cx = w / 2, cy = h * 0.34;
    g.globalAlpha = this.paused ? 0.25 : 1;
    for (const f of this.flies) {
      const wx = f.x * w + Math.sin(t * f.s + f.p) * 40, wy = h * 0.06 + f.y * h + Math.cos(t * f.s * 1.3 + f.p) * 20;
      const a = f.a + t * 0.08, pull = b == null ? v * v * (3 - 2 * v) : 0.8 + 0.2 * v;
      const x = wx + (cx + Math.cos(a) * R - wx) * pull, y = wy + (cy + Math.sin(a) * R * 0.7 - wy) * pull;
      const glow = 0.35 + 0.65 * v * (0.75 + 0.25 * Math.sin(t * 2 * f.s + f.p));
      for (const [yy, k] of [[y, 1], [2 * shore - y, 0.3]]) {
        if (yy > h || (k < 1 && yy < shore)) continue;
        const rad = f.r * (4 + 4 * v), grd = g.createRadialGradient(x, yy, 0, x, yy, rad);
        grd.addColorStop(0, `rgba(255,226,150,${glow * k})`); grd.addColorStop(1, 'rgba(255,200,90,0)');
        g.fillStyle = grd; g.fillRect(x - rad, yy - rad, 2 * rad, 2 * rad);
      }
    }
    g.globalAlpha = 1;
    g.lineWidth = 1;
    for (let i = 1; i < 12; i++) {  // ripples calm down as the level rises
      const y = shore + (h - shore) * (i / 12) ** 1.5;
      g.strokeStyle = `rgba(160,200,220,${0.12 - i * 0.007})`; g.beginPath();
      for (let x = 0; x <= w; x += 12) g.lineTo(x, y + Math.sin(x * 0.03 + t * 1.5 + i * 1.7) * (1 - v) * (1 + i * 0.4));
      g.stroke();
    }
  }
}
