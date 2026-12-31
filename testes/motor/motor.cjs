// Roda o motor original inteiro (engine.js + hidWorker.js) com USB simulado e grava roteiro, mensagens, E/S e arquivos.
// uso: electron(como Node) motor.cjs <cópia do original> <saída>
const fs = require('fs'), path = require('path'), Module = require('module'), wt = require('worker_threads'), { EventEmitter } = require('events');
const [src, out] = process.argv.slice(2).map(p => path.resolve(p)), dir = path.join(out, 'motor-node');
fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir, { recursive: true });
const D = (path, vid, pid, kind, o = {}) => ({ path, vid, pid, kind, itf: 0, usage: 1, usagePage: 1, serial: '', product: 'P ' + path, maker: 'M', ...o });
const devices = [
  D('asus', 0x0B05, 0x19AF, 'asus', { itf: 2, usagePage: 0xff72, usage: 0xa1, serial: '9876.54 3' }), D('woot0', 0x31E3, 0x1310, 'mudo', { itf: 1 }), D('woot1', 0x31E3, 0x1310, 'mudo', { itf: 2, usagePage: 0xff55 }), D('woot2', 0x31E3, 0x1310, 'mudo', { itf: 3, usagePage: 0x1337 }),
  D('msi', 0x0DB0, 0x76, 'msi', { usage: 0, serial: '7B931234' }), D('asrock', 0x26CE, 0x01A2, 'asrock'), D('eco-a', 0x1111, 1, 'eco', { usagePage: 1, usage: 0 }), D('eco-b', 0x1111, 1, 'eco', { usagePage: 0xff00 }),
  D('volta', 0x2222, 2, 'eco', { usagePage: 0xff00, failWrite: [5, 9] }), D('ocupado', 0x2222, 1, 'eco', { usagePage: 0xff00, serial: 'oc', failOpen: [0, 1] }), D('falha', 0x3333, 7, 'mudo'), D('nada', 0x9999, 1, 'mudo'), D('desligado', 0x1111, 2, 'eco', { usagePage: 0xff00, serial: 'd' }),
  D('msi2', 0x0DB0, 0x76, 'msi', { usagePage: 0xff00, usage: 1, itf: 1, serial: '7B931234' })
];
const cfg = { devices, log: path.join(dir, 'es.txt'), counters: new SharedArrayBuffer(400) };
fs.writeFileSync(cfg.log, '');
const fake = require('./hidfalso.cjs'), load = Module._load, hid = fake(cfg);
Module._load = function (n, ...r) { return n === 'node-hid' ? hid : load.call(this, n, ...r); };
const Real = wt.Worker;
wt.Worker = class extends Real { constructor(f, o) { super(`const M=require('module'),l=M._load,{workerData:w}=require('worker_threads');const h=require(${JSON.stringify(path.join(__dirname, 'hidfalso.cjs'))})(w.cfg);M._load=function(n,...r){return n==='node-hid'?h:l.call(this,n,...r)};require(${JSON.stringify(f)})`, { eval: true, workerData: { ...o.workerData, cfg } }); } };
const port = process.parentPort = new EventEmitter(), msgs = []; let marks = [], devs = [];
port.postMessage = m => { m = JSON.parse(JSON.stringify(m)); msgs.push(m); if (m.type === 'devices') devs = m.payload; if (m.type === 'device') devs = devs.map(d => (d.id === m.payload.id ? m.payload : d)); };
require(path.join(src, 'src/engine/engine.js'));
const steps = [], sleep = ms => new Promise(r => setTimeout(r, ms));
const send = async (type, payload, ms = 250) => { steps.push({ type, payload, ms }); port.emit('message', { data: { type, payload: JSON.parse(JSON.stringify(payload)) }, ports: [] }); await sleep(ms); };
const present = list => { steps.push({ present: list }); fake.present = list; };
let seed = 11; const rnd = () => (seed = (seed * 16807) % 2147483647) & 255, buf = n => Array.from({ length: n * 3 }, rnd);
const frame = async (only, ms) => {
  const p = {};
  for (const d of devs) if (d.descriptor && (!only || only.test(d.endpoint.path || d.id))) { const s = d.descriptor; p[d.id] = { device: { w: s.size[0], h: s.size[1], data: buf(s.size[0] * s.size[1]) }, subs: Object.fromEntries(s.subdevices.map(x => [x.name, { w: x.size[0], h: x.size[1], data: buf(x.size[0] * x.size[1]) }])), channels: Object.fromEntries(s.channels.map((c, i) => [c.name, buf([2, 30, 0, 80][i % 4])])) }; }
  await send('frame', p, ms); return p;
};
const id = re => devs.find(d => re.test(d.endpoint.path || d.id)).id;
(async () => {
  const data = path.join(dir, 'dados'); fs.mkdirSync(data);
  if (process.argv[4] === 'pulso') { // piscar a saída na tela Dispositivos: depende do ritmo, então compara quantidades
    present([7]); await send('init', { deviceSettings: {}, systemInfo: {}, language: 'pt-BR', noHardware: true, pluginFolders: [path.join(__dirname, 'plugins')], virtualDevices: false }, 600);
    await frame(null, 300); await send('pulse', { id: id(/eco/), channel: 'C1', ms: 1000 }, 1500); await send('pulse', { id: id(/eco/), ms: 300 }, 200); await send('pulse', { id: id(/eco/), ms: 1000 }, 1500);
    fs.writeFileSync(path.join(out, 'roteiro.json'), JSON.stringify({ devices, steps })); fs.writeFileSync(path.join(dir, 'mensagens.json'), JSON.stringify(msgs)); process.exit(0);
  }
  if (process.argv[4] === 'falhas') { // plugin que erra em todo quadro e aparelho que para de responder: erro na tela e nova tentativa
    devices[8].failWrite = [5, 1e9]; present([7, 8]);
    await send('init', { deviceSettings: { '1111:0001:x': { params: { n: 13 } } }, systemInfo: {}, language: 'pt-BR', noHardware: true, pluginFolders: [path.join(__dirname, 'plugins')], virtualDevices: false }, 600);
    for (let i = 0; i < 230; i++) await frame(null, 60);
    await sleep(1000); steps.at(-1).ms += 1000;
    fs.writeFileSync(path.join(out, 'roteiro.json'), JSON.stringify({ devices, steps })); fs.writeFileSync(path.join(dir, 'mensagens.json'), JSON.stringify(msgs)); process.exit(0);
  }
  present([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13]);
  await send('init', {
    deviceSettings: { '1111:0002:d': { enabled: false }, '0b05:19af:9876_54_3': { params: { shutdownMode: 'Cor escolhida', shutdownColor: '#102030' } }, '1111:0001:x': { params: { n: 4 } } }, systemInfo: { motherboard: 'ROG STRIX B850-F GAMING WIFI', manufacturer: 'ASUS', cpu: 'X' },
    cachePath: path.join(data, 'plugin-cache.json'), shutdownLog: path.join(data, 'shutdown-log.txt'), language: 'pt-BR', noHardware: true, pluginFolders: [path.join(src, 'plugins'), path.join(__dirname, 'plugins'), path.join(__dirname, 'nao-existe')], virtualDevices: true }, 1500);
  await frame(null, 500); await frame(null, 500); const same = await frame(/eco|woot/, 1100);
  await send('frame', same, 400); await send('frame', same, 400); // parado: o 1º reenvia (passou 0,9 s), o 2º não
  const eco = id(/eco/);
  await send('setParam', { id: eco, name: 'modo', value: 'B' }); await send('hardwareSave', { id: eco, mode: 'auto' }); await send('setParam', { id: eco, name: 'modo', value: 'A' }); await send('hardwareSave', { id: eco, mode: 'auto' }); await send('hardwareSave', { id: eco, mode: 'x' }); await send('hardwareSave', { id: 'nao' }); await send('hardwareSave', { id: id(/woot/), mode: 'static' });
  await send('setParam', { id: eco, name: 'nenhum', value: 1 }); await send('setParam', { id: eco, name: 'n', value: '5' }); await frame(/eco/, 300); await send('setParam', { id: eco, name: 'n', value: 13 }); await send('setParam', { id: eco, name: 'n', value: 3 });
  await frame(/volta/, 200); await frame(/volta/, 200); await frame(/volta/, 200); await frame(/volta/, 200); await frame(/volta/, 200); await frame(/volta/, 400);
  await send('setEnabled', { id: eco, enabled: false }); await frame(/eco/); await send('setParam', { id: eco, name: 'modo', value: 'B' }); await send('setEnabled', { id: eco, enabled: true }, 400); await send('setEnabled', { id: id(/desligado/), enabled: true }, 400);
  await send('reload', { id: eco }, 400); await send('getLogs', { id: eco }); await send('clearLogs', { id: eco }); await send('getLogs', { id: eco }); await send('getLogs', { id: 'nao' });
  await send('settings', { id: id(/woot/), settings: { enabled: true, params: { LightingMode: 'Fixa', fixedColor: '#0a0b0c' } } });
  present([0, 13, 4, 5, 6, 7, 8]); await send('usbChanged', {}, 500);
  present([0, 1, 2, 3, 4, 13, 5, 6, 7, 8]); await send('usbChanged', {}, 800); await frame(null, 500);
  await send('config', { language: 'en' }); await send('config', { virtualDevices: false }, 400);
  await send('rescan', {}, 1200); await frame(null, 500);
  await send('shutdown', { suspending: true }, 800); await send('resume', {}, 1200); await frame(null, 500);
  await send('shutdown', { suspending: false }, 900);
  fs.writeFileSync(path.join(out, 'roteiro.json'), JSON.stringify({ devices, steps })); fs.writeFileSync(path.join(dir, 'mensagens.json'), JSON.stringify(msgs));
  console.log(steps.length, 'passos,', msgs.length, 'mensagens'); process.exit(0);
})();
