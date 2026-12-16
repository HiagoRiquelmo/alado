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
