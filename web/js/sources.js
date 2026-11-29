import { UUID, CMD, FLAG, RATE, decodeData, decodeStatus, encodeData } from './protocol.js';

// Both sources call on.samples(list), on.status(obj), on.disconnect().
export class BleSource {
  demo = false;
  constructor(on) { this.on = on; }

  async connect() {
    this.device = await navigator.bluetooth.requestDevice({ filters: [{ services: [UUID.service] }] });
    this.device.addEventListener('gattserverdisconnected', () => this.on.disconnect());
    const server = await this.device.gatt.connect();
    try {
      const svc = await server.getPrimaryService(UUID.service);
      this.control = await svc.getCharacteristic(UUID.control);
      const status = await svc.getCharacteristic(UUID.status);
      status.addEventListener('characteristicvaluechanged', e => this.on.status(decodeStatus(e.target.value)));
      await status.startNotifications();
      const first = decodeStatus(await status.readValue());
      if (first.version !== 1) throw new Error('Firmware and web app versions do not match. Re-flash the firmware.');
      const data = await svc.getCharacteristic(UUID.data);
      data.addEventListener('characteristicvaluechanged', e => this.on.samples(decodeData(e.target.value)));
      await data.startNotifications();
      this.on.status(first);
      await this.send(CMD.start);
    } catch (e) {
      this.device.gatt.disconnect();
      throw e;
    }
  }
  send(cmd) { return this.control.writeValueWithResponse(Uint8Array.of(cmd)); }
  disconnect() { this.device?.gatt.disconnect(); }
}

// Random, made-up signal: pulse, slow drift, breathing. Goes through the real packet codec.
export class SimSource {
  demo = true;
  #n = 0; #cal = 0; #drift = 0;
  constructor(on) { this.on = on; }

  sample() {
    const t = this.#n++ / RATE;
    this.#drift = this.#drift * 0.999 + (Math.random() - 0.5) * 0.0004;
    const act = 0.003 * Math.sin(2 * Math.PI * t / 37) + this.#drift;
    const pulse = 0.006 * Math.max(0, Math.sin(2 * Math.PI * 1.15 * t)) ** 2;
    const resp = 0.0008 * Math.sin(2 * Math.PI * 0.25 * t);
    const noise = () => (Math.random() - 0.5) * 0.0004;
    return {
      red: Math.round(150000 * 10 ** -(-act * 0.6 + pulse * 0.5 + resp + noise())),
      ir: Math.round(150000 * 10 ** -(act + pulse + resp + noise())),
    };
  }
  tick() {
    const first = this.#n, pair = [this.sample(), this.sample()];
    const cal = this.#cal > 0 && this.#cal--;
    this.on.samples(decodeData(encodeData(first, FLAG.contact | (cal ? FLAG.calibrating : 0), pair)));
  }
  async connect() {
    this.on.status({ version: 1, sensorOk: true, running: true, redPA: 30, irPA: 30, batteryMv: 0 });
    this.timer = setInterval(() => this.tick(), 2000 / RATE);
  }
  async send(cmd) { if (cmd === CMD.calibrate) this.#cal = 25; }
  disconnect() { clearInterval(this.timer); this.on.disconnect(); }
}
