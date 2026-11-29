import test from 'node:test';
import assert from 'node:assert/strict';
import { decodeData, encodeData, FLAG, RATE } from '../js/protocol.js';
import { Processor, toHb } from '../js/dsp.js';
import { Session } from '../js/session.js';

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

test('a step artifact pauses output and leaves the level unchanged', () => {
  const p = new Processor();
  let before, after, invalid = 0;
  for (let i = 0; i < 400; i++) before = p.push(mk(i, [0.001, 0.002]));
  for (let i = 400; i < 800; i++) { after = p.push(mk(i, [0.101, 0.152])); if (!after.valid) invalid++; }
  assert.ok(before.valid && after.valid && invalid > RATE);
  assert.ok(Math.abs(after.ox - before.ox) < 1e-6);
});

test('lost packets and lost contact are invalid', () => {
  const p = new Processor();
  for (let i = 0; i < 100; i++) p.push(mk(i));
  assert.equal(p.push(mk(150)).reason, 'lost data');
  assert.equal(p.push(mk(151, [0, 0], 0)).reason, 'no contact');
});

test('session: level rises above baseline, falls below, and invalid data pauses it', () => {
  const ox = (v, i) => ({ valid: true, hbo: v, hbr: 0, ox: v + Math.sin(i) });
  const s = new Session(20, 10);
  for (let i = 0; i < 250; i++) s.push(ox(0, i));
  assert.equal(s.phase, 'train');
  const n = s.n;
  s.push({ valid: false }); assert.equal(s.n, n);
  for (let i = 0; i < 200; i++) s.push(ox(2, i));
  assert.ok(s.level > 0.7, `high ${s.level}`);
  for (let i = 0; i < 250; i++) s.push(ox(-3, i));
  assert.ok(s.level < 0.3, `low ${s.level}`);
  while (s.phase !== 'done') s.push(ox(0, 0));
  assert.equal(s.summary().seconds, 20);
});
