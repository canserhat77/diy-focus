// Keep in sync with firmware/src/protocol.h
const uuid = n => `7d1e000${n}-5c3a-4b8e-9f21-6a0c4d5e1b70`;
export const UUID = { service: uuid(1), data: uuid(2), control: uuid(3), status: uuid(4) };
export const CMD = { stop: 0, start: 1, calibrate: 2 };
export const FLAG = { contact: 1, saturated: 2, calibrating: 4, button: 8 };
export const RATE = 25;

const u24 = (v, o) => v.getUint8(o) | v.getUint8(o + 1) << 8 | v.getUint8(o + 2) << 16;

export function decodeData(v) {
  const first = v.getUint32(0, true), flags = v.getUint8(4), count = v.getUint8(5);
  if (v.byteLength < 6 + count * 6) throw new Error('short packet');
  return Array.from({ length: count }, (_, i) =>
    ({ index: first + i, flags, red: u24(v, 6 + 6 * i), ir: u24(v, 9 + 6 * i) }));
}

export function encodeData(first, flags, samples) {
  const v = new DataView(new ArrayBuffer(6 + 6 * samples.length));
  v.setUint32(0, first, true); v.setUint8(4, flags); v.setUint8(5, samples.length);
  samples.forEach((s, i) => [s.red, s.ir].forEach((x, j) => {
    for (let k = 0; k < 3; k++) v.setUint8(6 + 6 * i + 3 * j + k, x >> (8 * k) & 255);
  }));
  return v;
}

export const decodeStatus = v => ({
  version: v.getUint8(0), sensorOk: !!v.getUint8(1), running: !!v.getUint8(2),
  redPA: v.getUint8(3), irPA: v.getUint8(4), batteryMv: v.getUint16(5, true),
});
