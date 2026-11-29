import test from 'node:test';
import assert from 'node:assert/strict';
import { decodeData, encodeData, FLAG, RATE } from '../js/protocol.js';
import { Processor, toHb } from '../js/dsp.js';
import { Session, WARMUP } from '../js/session.js';

const mk = (index, od = [0, 0], flags = FLAG.contact) =>
  ({ index, flags, red: 150000 * 10 ** -od[0], ir: 150000 * 10 ** -od[1] });

test('packet round trip keeps 18-bit values', () => {
  const s = [{ red: 262143, ir: 1 }, { red: 150000, ir: 70000 }];
  const v = encodeData(4000000000, 9, s);
  assert.equal(v.byteLength, 18);
  assert.deepEqual(decodeData(v), s.map((x, i) => ({ index: 4000000000 + i, flags: 9, ...x })));
});

test('Beer-Lambert inversion recovers known concentrations', () => {
  const o = 2, r = -1;
  const { hbo, hbr } = toHb((319.6 * o + 3226.56 * r) / 1e6, (1154 * o + 726.44 * r) / 1e6);
  assert.ok(Math.abs(hbo - o) < 1e-9 && Math.abs(hbr - r) < 1e-9);
});

test('pulse is detected at several rates, and not in noise', () => {
  for (const bpm of [50, 72, 110]) {
    const p = new Processor();
    for (let i = 0; i < 12 * RATE; i++) {
      const th = 2 * Math.PI * bpm / 60 * i / RATE, od = 0.003 * (Math.sin(th) + 0.4 * Math.sin(2 * th));
      p.push(mk(i, [od, od]));
    }
    assert.ok(Math.abs(p.pulse() - bpm) < 4, `${bpm}: ${p.pulse()}`);
  }
  let found = 0, seed = 1;
  const rnd = () => (seed = seed * 16807 % 2147483647) / 2147483647;
  for (let k = 0; k < 20; k++) {
    const p = new Processor();
    for (let i = 0; i < 12 * RATE; i++) { const e = 0.001 * rnd(); p.push(mk(i, [e, e])); }
    if (p.pulse()) found++;
  }
  assert.ok(found <= 1, `${found} false pulses`);
});

test('a bump that recovers slowly does not become a permanent step', () => {
  const p = new Processor(); let before, after, invalid = 0;
  for (let i = 0; i < 1500; i++) {
    const bump = i < 500 ? 0 : 0.01 * Math.exp(-(i - 500) / 60), o = 0.0003 * Math.sin(i * 0.3);
    const r = p.push(mk(i, [0.001 + bump + o, 0.002 + 0.6 * bump + o]));
    if (i === 490) before = r;
    if (i > 500 && !r.valid) invalid++;
    after = r;
  }
  assert.ok(before.valid && after.valid && invalid > 3 * RATE, `${invalid}`);
  assert.ok(Math.abs(after.ox - before.ox) < 0.3, `${before.ox} ${after.ox}`);
});

test('a lasting level change is kept, not hidden', () => {
  const p = new Processor(); let before, after;
  for (let i = 0; i < 1000; i++) { const s = i < 500 ? 0 : 0.01; const r = p.push(mk(i, [0, s])); if (i === 490) before = r; after = r; }
  assert.ok(Math.abs(after.ox - before.ox) > 3);
});

test('lost packets and lost contact are invalid', () => {
  const p = new Processor();
  for (let i = 0; i < 100; i++) p.push(mk(i));
  assert.equal(p.push(mk(150)).reason, 'lost data');
  assert.equal(p.push(mk(151, [0, 0], 0)).reason, 'no contact');
});

// Deterministic noise. ox(t, phase) is sampled through a whole session.
function rng(seed) { return () => (seed = seed * 16807 % 2147483647) / 2147483647; }
function run(ox, cycles = 4, mode = 'train') {
  const s = new Session(cycles, { mode, random: rng(12345) });
  for (let i = 0; s.phase !== 'done'; i++) { const v = ox(i / RATE, s.phase); s.push({ valid: true, ox: v, hbo: v, hbr: 0 }); }
  return s;
}

test('timeline: 4 cycles are 3 minutes after warm-up, and invalid data pauses it', () => {
  const s = run(() => 0);
  assert.equal(s.summary().seconds, 180); assert.equal(s.blocks.length, 9);
  const p = new Session(4); p.push({ valid: false }); assert.equal(p.remaining, WARMUP);
});

test('drift alone rarely produces a verdict, and is flagged', () => {
  const shapes = [t => 0.062 * t, ...[40, 80, 160].map(tau => t => 8 * (1 - Math.exp(-t / tau)))];
  let hits = 0, N = 0;
  for (const f of shapes) for (let k = 1; k <= 50; k++) {
    const g = rng(k * 15485863 % 2147483647), s = new Session(7, { random: g });
    for (let i = 0; s.phase !== 'done'; i++) s.push({ valid: true, ox: f(i / RATE) + 0.2 * Math.sin(i / RATE * 1.7) + 0.1 * g() });
    N++; if (s.summary().verdict.includes('during')) hits++;
  }
  assert.ok(hits / N <= 0.09, `false positives ${hits}/${N}`);
  assert.ok(run(t => 0.062 * t + 0.1 * Math.sin(t)).summary().drifting);
});

test('warm-up waits for calm, within limits', () => {
  const len = f => { const s = new Session(4); let i = 0; while (s.phase === 'warmup') s.push({ valid: true, ox: f(i++ / RATE) }); return Math.round(i / RATE); };
  assert.equal(len(() => 0), 120); assert.equal(len(t => 0.1 * t), 300);
  const mid = len(t => 10 * Math.exp(-t / 60)); assert.ok(mid > 120 && mid < 300, `${mid}`);
});

test('a real focus effect is found, in both directions and despite mild drift', () => {
  for (const [d, v] of [[1, 'higher during focus'], [-1, 'lower during focus']]) {
    const g = rng(7), r = run((t, ph) => 0.005 * t + (ph === 'focus' ? d : 0) + 0.4 * (g() - 0.5), 7).summary();
    assert.equal(r.verdict, v);
  }
});

test('stopped or movement-filled sessions are unreliable', () => {
  const s = new Session(4);
  for (let i = 0; i < 6000; i++) s.push({ valid: true, ox: 0 });
  assert.equal(s.summary().verdict, 'unreliable');
  const r = run(() => 0); r.invalid = r.valid;
  assert.equal(r.summary().verdict, 'unreliable');
});

test('random drifting signals rarely produce a verdict', () => {
  let hits = 0, N = 300;
  for (let k = 1; k <= N; k++) {
    const g = rng(k * 7919); let slow = 0;
    const s = run(() => { slow += 0.02 * (g() - 0.5) - slow / (RATE * 60); return slow; }, k % 2 ? 4 : 7);
    if (s.summary().verdict.includes('during')) hits++;
  }
  assert.ok(hits / N <= 0.09, `false positives ${hits}/${N}`);
});

test('movement detection catches a small bump but not the pulse', () => {
  const p = new Processor(); let bad = 0, moved = false;
  for (let i = 0; i < 1000; i++) {
    const od = 0.0004 * Math.sin(2 * Math.PI * 1.28 * i / RATE) + (i >= 600 && i < 615 ? 0.005 : 0);
    const r = p.push(mk(i, [od, od]));
    if (i > 115 && i < 600 && !r.valid) bad++;  // start-up: 1.5 s hold + 3 s settling
    if (r.reason === 'movement') moved = true;
  }
  assert.equal(bad, 0); assert.ok(moved);
});

test('slow body rhythms near the cycle length rarely look like focus', () => {
  let hits = 0, N = 0;
  for (const period of [30, 37, 40, 44, 55]) for (let k = 1; k <= 60; k++) {
    const g = rng(k * 104729), ph = 6.283 * g(), s = new Session(7, { random: g });
    for (let i = 0; s.phase !== 'done'; i++) s.push({ valid: true, ox: Math.sin(6.283 * i / RATE / period + ph) + 0.1 * g() });
    N++; if (s.summary().verdict.includes('during')) hits++;
  }
  assert.ok(hits / N <= 0.1, `false positives ${hits}/${N}`);
});
