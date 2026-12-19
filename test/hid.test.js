'use strict';
// Conexão HID dos plugins: ligar/desligar reabre, aparelho que volta é reiniciado e erro é tentado de novo.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const Module = require('module');
const tmp = require('./_tmp');

const PLUGIN = `
export function Name() { return 'Teste'; }
export function VendorId() { return 1; }
export function ProductId() { return 2; }
export function Initialize() { device.write([0, 1], 2); }
export function Render() { device.write([0, 2], 2); }
export function Shutdown() { device.write([0, 3], 2); }
`;

function setup(t) {
  const opened = [], workers = [];
  const hid = { failOpen: false };
  class FakeHid {
    constructor(p) { if (hid.failOpen) throw new Error('ocupado'); this.path = p; this.writes = []; this.closed = false; opened.push(this); }
    write(b) { if (this.closed) throw new Error('fechado'); this.writes.push([...b][1]); return b.length; }
    close() { this.closed = true; }
  }
  class FakeWorker {
    constructor(_f, { workerData }) { this.busy = new Int32Array(workerData.busy); this.on = (ev, fn) => { this[ev] = fn; }; this.batches = 0; workers.push(this); }
    postMessage(m) { if (m.type === 'batch') this.batches++; }
    done(error = null) { Atomics.store(this.busy, 0, 0); this.message({ type: 'done', error }); }
  }
  const wt = require('worker_threads'), realWorker = wt.Worker, realLoad = Module._load;
  wt.Worker = FakeWorker;
  const endpoint = { path: 'x', vendorId: 1, productId: 2, interface: 0, usage: 1, usagePage: 1 };
  Module._load = function (name, ...rest) { return name === 'node-hid' ? { HID: FakeHid, devices: () => [endpoint], devicesAsync: async () => [endpoint] } : realLoad.call(this, name, ...rest); };
  const file = require.resolve('../src/engine/providers/plugin');
  delete require.cache[file];
  const { create } = require(file);
  Module._load = realLoad;
  t.after(() => { wt.Worker = realWorker; delete require.cache[file]; });
  const dir = tmp(t);
  fs.writeFileSync(path.join(dir, 'Teste.js'), PLUGIN);
  const state = { devices: new Map(), settings: {}, systemInfo: {}, frames: {} };
  const p = create({ state, send() {}, t: k => k, isEnabled: () => true, publish() {}, pushDevices() {}, scheduleRender() {}, removeProvider() {}, log() {} });
  return { p, state, hid, opened, workers, start: () => { p.configure({ pluginFolders: [dir] }); return [...state.devices.values()][0]; } };
}

test('desligar e ligar usa uma conexão nova (a antiga pode estar morta)', t => {
  const { p, opened, start } = setup(t);
  const rt = start();
  assert.equal(rt.status, 'running');
  p.setEnabled(rt, false);
  assert.equal(rt.status, 'disabled');
  assert.deepEqual(opened[0].writes, [1, 3]); // Initialize e Shutdown saíram antes de fechar
  assert.ok(opened[0].closed);
  p.setEnabled(rt, true);
  assert.equal(rt.status, 'running');
  assert.equal(opened.length, 2);
  assert.deepEqual(opened[1].writes, [1]);
});

test('aparelho recolocado: quando a escrita volta, o plugin inicializa de novo, sem Shutdown', t => {
  const { p, opened, workers, start } = setup(t);
  const rt = start();
  rt.fresh = true; p.render(1000);
  workers[0].done('desconectado');
  assert.equal(opened.length, 1);
  workers[0].done();
  assert.equal(opened.length, 2);
  assert.deepEqual(opened[0].writes, [1]);
  assert.deepEqual(opened[1].writes, [1]);
  assert.equal(rt.status, 'running');
  workers[0].message({ type: 'done', error: null }); // resposta atrasada da thread antiga: ignorada
  assert.equal(opened.length, 2);
});

test('dispositivo que falhou ao abrir é tentado de novo sozinho', t => {
  const { p, hid, start } = setup(t);
  hid.failOpen = true;
  const rt = start();
  assert.equal(rt.status, 'error');
  hid.failOpen = false;
  p.poll();
  assert.equal(rt.status, 'error'); // ainda não deu o tempo
  rt.retryAt = 0;
  p.poll();
  assert.equal(rt.status, 'running');
  assert.equal(rt.error, null);
});

test('relatórios "feature" e pausas do Render saem pela thread do dispositivo, na ordem', async t => {
  const { PluginInstance } = require('../src/engine/pluginHost');
  assert.ok(PluginInstance);
  // a thread de verdade, com um node-hid falso dentro dela
  const { Worker } = require('worker_threads');
  const busy = new Int32Array(new SharedArrayBuffer(4));
  const code = `const M = require('module'), real = M._load, { parentPort } = require('worker_threads');
    class HID { write(b) { parentPort.postMessage({ type: 'w', b: [...b] }); } sendFeatureReport(b) { if (!Buffer.isBuffer(b)) throw new Error('tipo'); parentPort.postMessage({ type: 'f', b: [...b] }); } close() {} }
    M._load = function (n, ...r) { return n === 'node-hid' ? { HID } : real.call(this, n, ...r); };
    require(${JSON.stringify(path.join(__dirname, '..', 'src', 'engine', 'hidWorker.js'))});`;
  const w = new Worker(code, { eval: true, workerData: { busy: busy.buffer } });
  t.after(() => w.terminate());
  const got = [];
  await new Promise((resolve, reject) => {
    w.on('error', reject);
    w.on('message', m => { got.push(m); if (m.type === 'done') resolve(); });
    Atomics.store(busy, 0, 1);
    w.postMessage({ type: 'batch', path: 'x', bufs: [{ feature: Buffer.from([0x53, 1]) }, { wait: 5 }, Buffer.from([1, 2])] });
  });
  assert.deepEqual(got, [{ type: 'f', b: [0x53, 1] }, { type: 'w', b: [1, 2] }, { type: 'done', error: null }]);
});

test('Render com send_report: nada é escrito na thread do motor', t => {
  const s = setup(t);
  const rt = s.start();
  const inst = rt.inst, sent = [];
  s.workers[0].postMessage = m => sent.push(m);
  inst.call = fn => { if (fn === 'Render') { inst.io.sendFeature(Buffer.from([0x52])); inst.io.pause(13); inst.io.sendFeature(Buffer.from([0x53])); } };
  rt.fresh = true; s.p.render(1000);
  assert.deepEqual(sent[0].bufs.map(o => (o.wait ? o.wait : [...o.feature])), [[0x52], 13, [0x53]]);
  assert.deepEqual(s.opened[0].writes, [1]);
});

test('escrita com resposta: uma por vez, descartando respostas velhas; se uma falta, não espera pelas outras', async t => {
  const { Worker } = require('worker_threads');
  const run = async silent => {
    const busy = new Int32Array(new SharedArrayBuffer(4));
    const code = `const M = require('module'), real = M._load, { parentPort } = require('worker_threads');
      let queue = [[9], [9]];
      class HID { write(b) { parentPort.postMessage('w' + b[0]); if (!${silent}) queue.push([b[0]]); } readTimeout(ms) { const r = queue.shift() || []; if (ms) parentPort.postMessage('r' + (r[0] ?? '-')); return r; } close() {} }
      M._load = function (n, ...r) { return n === 'node-hid' ? { HID } : real.call(this, n, ...r); };
      require(${JSON.stringify(path.join(__dirname, '..', 'src', 'engine', 'hidWorker.js'))});`;
    const w = new Worker(code, { eval: true, workerData: { busy: busy.buffer } });
    t.after(() => w.terminate());
    const got = [];
    await new Promise((resolve, reject) => {
      w.on('error', reject);
      w.on('message', m => { if (m.type === 'done') { assert.equal(m.error, null); resolve(); } else got.push(m); });
      Atomics.store(busy, 0, 1);
      w.postMessage({ type: 'batch', path: 'x', bufs: [1, 2, 3].map(n => ({ write: Buffer.from([n]), reply: 20 })) });
    });
    return got.join(' ');
  };
  assert.equal(await run(false), 'w1 r1 w2 r2 w3 r3');
  assert.equal(await run(true), 'w1 r- w2 w3');
});

test('device.memory: o que o plugin guarda vale na próxima abertura; write_reply no Render sai pela thread', t => {
  const s = setup(t), dir = tmp(t);
  s.state.cachePath = path.join(dir, 'plugin-cache.json');
  const rt = s.start();
  const m = rt.inst.opts.memory;
  assert.equal(m.get('swap'), undefined);
  m.set('swap', 48);
  assert.deepEqual(Object.values(JSON.parse(fs.readFileSync(path.join(dir, 'plugin-memory.json'), 'utf8'))), [{ swap: 48 }]);
  const sent = [];
  s.workers[0].postMessage = x => sent.push(x);
  rt.inst.call = fn => { if (fn === 'Render') rt.inst.io.writeReply(Buffer.from([0, 7]), 100); };
  rt.fresh = true; s.p.render(1000);
  assert.deepEqual(sent[0].bufs.map(o => [[...o.write], o.reply]), [[[0, 7], 100]]);
});
