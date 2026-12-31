// node-hid simulado: aparelhos descritos em JSON, contadores divididos entre a thread do motor e a de escrita.
const fs = require('fs');
module.exports = ({ devices, log, counters }) => {
  const n = new Int32Array(counters), put = (p, s) => fs.appendFileSync(log, p + ' ' + s + '\n');
  const rep = (k, o) => { const r = new Array(k).fill(0); for (const i in o) r[i] = o[i]; return r; };
  class HID {
    constructor(p) {
      this.i = devices.findIndex(d => d.path === p); this.d = devices[this.i]; this.p = p; this.q = []; this.hw = { counts: [1, 1, 10, 10, 2, 3, 0x1E, 8], swap: 0 };
      const k = Atomics.add(n, this.i * 2, 1), f = this.d.failOpen; put(p, 'open');
      if (f && k >= f[0] && k < f[1]) throw new TypeError('cannot open device with path ' + p + ': simulado');
    }
    count() { const k = Atomics.add(n, this.i * 2 + 1, 1), f = this.d.failWrite; if (f && k >= f[0] && k < f[1]) throw new TypeError('Cannot write to hid device: simulado'); }
    write(b) {
      if (this.closed) throw new TypeError('Cannot write to closed device');
      b = [...b]; put(this.p, 'w ' + b); this.count(); const k = this.d.kind;
      if (k === 'msi') this.q = [rep(64, { 0: 1, 1: 0x5A, 2: b[1] === 0xB0 ? 0x15 : 0 })];
      if (k === 'eco') this.q.push([0, b[1], 7]);
      if (k === 'asus') { if (b[1] === 0x82) this.q.push(rep(65, { 0: 0xEC, 1: 2, 2: 65, 3: 66, 4: 49 })); if (b[1] === 0xB0) this.q.push(rep(65, { 0: 0xEC, 1: 0x30, 6: 2, 31: 3, 33: 1 })); }
      if (k === 'asrock') { const hw = this.hw, r = rep(64, { 3: b[3] }); if (b[1] === 0x14) [0xFF, hw.counts, hw.swap].forEach((v, i) => { if (b[3] === i + 1) [v].flat().forEach((x, j) => { r[4 + j] = x; }); }); if (b[1] === 0x15 && b[3] === 2) hw.counts = b.slice(4, 12); if (b[1] === 0x15 && b[3] === 3) hw.swap = b[4]; this.q.push(r); }
      return b.length;
    }
    readTimeout(ms) { if (this.closed) throw new TypeError('Cannot access closed device'); put(this.p, 'r ' + ms); return this.q.shift() || []; }
    sendFeatureReport(b) { put(this.p, 'f ' + [...b]); this.count(); return b.length; }
    getFeatureReport(id, k) { put(this.p, 'g ' + id + ',' + k); if (id === 9) return [9, 8, 7]; if (id !== 0x52 || this.d.kind !== 'msi') throw new TypeError('could not get feature report from device: simulado'); const r = new Array(185).fill(0xEE); r[0] = id; return r; }
    close() { if (!this.closed) put(this.p, 'close'); this.closed = true; }
  }
  const toNode = () => module.exports.present.map(i => devices[i]).map(d => ({ path: d.path, vendorId: d.vid, productId: d.pid, interface: d.itf, ...(d.usage ? { usage: d.usage } : {}), ...(d.usagePage ? { usagePage: d.usagePage } : {}), serialNumber: d.serial, product: d.product, manufacturer: d.maker }));
  return { HID, devices: toNode, devicesAsync: async () => toNode() };
};
module.exports.present = [];
