// Gera testes/quadro.json: quadros de cores e o texto que a ponte real (bridge.js) manda para eles.
import fs from 'fs'; import vm from 'vm'; import path from 'path';
const out = [], D = import.meta.dirname, host = { postMessage: s => out.push(s), addEventListener() {} }, w = { chrome: { webview: host } }; w.top = w; w.window = w;
vm.runInNewContext(fs.readFileSync(path.join(D, '../../src/app/bridge.js'), 'utf8'), Object.assign(w, { console, setTimeout, Uint16Array, Uint8Array }));
const b = (n, s) => Uint8Array.from({ length: n }, (_, i) => (i * 37 + s) & 255), cases = [
  {}, { a: { device: { w: 2, h: 1, data: b(6, 0) }, subs: {}, channels: {} } }, { 'á::"\x01': { device: null, subs: { 's 1': { w: 1, h: 1, data: b(3, 250) } }, channels: { 'Canal 1': b(9000 * 3, 5), z: b(0, 0) } } },
  { x: { device: { w: 100, h: 100, data: b(30000, 9) }, subs: { q: { w: 3, h: 2, data: b(18, 1) } }, channels: { c: b(256, 0) } }, y: { subs: {}, channels: { d: b(3, 255) } } }];
const plain = c => Object.entries(c).map(([id, f]) => [id, f.device ? [f.device.w, f.device.h, [...f.device.data]] : null, Object.entries(f.subs).map(([n, g]) => [n, g.w, g.h, [...g.data]]), Object.entries(f.channels).map(([n, d]) => [n, [...d]])]);
const r = cases.map(c => { out.length = 0; w.api.engine.frame(c); return { texto: [...out[0]].map(x => x.charCodeAt(0)), quadro: plain(c) }; });
fs.writeFileSync(path.join(D, '../quadro.json'), JSON.stringify(r)); console.log(r.map(x => x.texto.length).join(' '));
