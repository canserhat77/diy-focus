import { UUID, CMD, FLAG, decodeData, decodeStatus, encodeData } from './protocol.js';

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
      if (![1, 2, 3].includes(first.version)) throw new Error('Firmware and web app versions do not match. Re-flash the firmware.');
      const data = await svc.getCharacteristic(UUID.data);
      data.addEventListener('characteristicvaluechanged', e => this.on.samples(decodeData(e.target.value)));
      await data.startNotifications();
      this.on.status(first);
      await this.send(CMD.start);
      // Keeps the board from dropping the link (it does after 15 s of silence).
      this.ping = setInterval(() => this.send(CMD.ping).catch(() => {}), 5000);
      this.device.addEventListener('gattserverdisconnected', () => clearInterval(this.ping));
    } catch (e) {
      this.device.gatt.disconnect();
      throw e;
    }
  }
  // One write at a time: Web Bluetooth rejects overlapping operations.
  send(cmd) {
    const next = (this.queue ?? Promise.resolve()).catch(() => {}).then(() => this.control.writeValueWithResponse(Uint8Array.of(cmd)));
    this.queue = next;
    return next;
  }
  disconnect() { clearInterval(this.ping); this.device?.gatt.disconnect(); }
}

// Random, made-up signal at 100 Hz: pulse, slow drift, breathing at 6/min that sways the heart
// rate. Goes through the real packet codec.
const SIM_RATE = 100;
export class SimSource {
  demo = true;
  #n = 0; #cal = 0; #drift = 0; #beat = 0;
  constructor(on) { this.on = on; }

  sample() {
    const t = this.#n++ / SIM_RATE;
    this.#drift = this.#drift * 0.99975 + (Math.random() - 0.5) * 0.0002;
    const act = 0.003 * Math.sin(2 * Math.PI * t / 37) + this.#drift;
    this.#beat += (66 + 5 * Math.sin(2 * Math.PI * t / 10) + 2 * (Math.random() - 0.5)) / 60 / SIM_RATE;
    const pulse = 0.006 * Math.max(0, Math.sin(2 * Math.PI * this.#beat)) ** 2;
    const resp = 0.0008 * Math.sin(2 * Math.PI * 0.1 * t);
    const noise = () => (Math.random() - 0.5) * 0.0004;
    return {
      red: Math.round(150000 * 10 ** -(-act * 0.6 + pulse * 0.5 + resp + noise())),
      ir: Math.round(150000 * 10 ** -(act + pulse + resp + noise())),
    };
  }
  tick() {
    const first = this.#n, four = [0, 1, 2, 3].map(() => this.sample());
    const cal = this.#cal > 0 && this.#cal--;
    this.on.samples(decodeData(encodeData(first, FLAG.contact | (cal ? FLAG.calibrating : 0), four)));
  }
  async connect() {
    this.on.status({ version: 2, sensorOk: true, running: true, redPA: 30, irPA: 30, batteryMv: 0 });
    this.timer = setInterval(() => this.tick(), 4000 / SIM_RATE);
  }
  async send(cmd) { if (cmd === CMD.calibrate) this.#cal = 25; }
  disconnect() { clearInterval(this.timer); this.on.disconnect(); }
}
