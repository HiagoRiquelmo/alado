// Mesmo cenário nos dois motores. cases(P, Q): lista; runCase(PluginInstance, setClock, case): texto com toda a E/S.
function cases(plug, qdir, msiPids) {
  const out = [], sys = m => ({ motherboard: m, manufacturer: 'X', cpu: 'CPU' }), O = ['RGB', 'RBG', 'GRB', 'GBR', 'BRG', 'BGR'];
  for (const pid of msiPids) for (const size of [0, 162, 185]) out.push({ k: 'msi', f: plug + '/MSI_Mystic_Light.js', vid: pid < 0x1000 ? 0x0DB0 : 0x1462, pid, size, has50: size === 0, params: size === 162 ? { boardOrder: O[pid % 6], headerOrder: O[(pid >> 3) % 6], argbOrder: O[(pid >> 5) % 6] } : {}, si: sys('MSI ' + pid) });
  [[1, 1, 10, 10, 2, 3, 0x1E, 8], [0, 0, 80, 80, 80, 6, 4, 80], [1, 1, 200, 1, 0x1E, 0x1E, 2, 40]].forEach((counts, a) => O.forEach((o, i) => out.push({ k: 'asrock', f: plug + '/ASRock_Polychrome_USB.js', vid: 0x26CE, pid: 0x01A2, counts, swap: i & 1 ? 0x24 : 0, silent: a === 2 && i === 5, params: { boardOrder: o, argbOrder: O[5 - i], headerOrder: O[(i + 2) % 6], LightingMode: i === 4 ? 'Fixa' : 'Efeito', fixedColor: '#1280fe' }, si: sys('B550 Pro4') })));
  const SM = ['Parecido com o efeito', 'Última cor do efeito', 'Respirar', 'Ciclo de cores', 'Arco-íris', 'Cor escolhida', 'Apagar', 'Gravado no dispositivo'];
  [0x1867, 0x1872, 0x18A3, 0x18A5, 0x18F3, 0x1939, 0x19AF, 0x1AA6].forEach((pid, i) => SM.forEach((s, j) => out.push({ k: 'asus', f: plug + '/ASUS_Aura_USB.js', vid: 0x0B05, pid, table: [i % 4, 3 + (j % 5), i % 3], silent: i === 7 && j > 4, fx: (i + j) % 4, params: { shutdownMode: s, shutdownColor: '#ff8001', savedPlan: j % 2 ? '{"mode":1,"colors":[[1,2,3],[4,5,6]]}' : '{x', boardOrder: O[i % 6], headerOrder: O[j % 6], argbOrder: O[(i + j) % 6] }, si: sys(['ROG STRIX B850-F GAMING WIFI', 'PRIME Z790-A WIFI', 'Outra placa', 'Unknown'][(i + j) % 4]) })));
  for (const b of [0x1100, 0x1200, 0x1210, 0x1220, 0x1230, 0x1300, 0x1310, 0x1320, 0x1340, 0x1400, 0x1500, 0x1510]) for (const m of [0, 1, 2]) for (const up of [0xFF55, 0x1337]) out.push({ k: 'wooting', f: plug + '/Wooting_Keyboard.js', vid: 0x31E3, pid: b | m, up, susp: m === 1, params: { LightingMode: m === 2 ? 'Fixa' : 'Efeito', fixedColor: '#aabbcc', restoreOnExit: m === 0 ? '1' : '0' }, si: sys('x') });
  for (const f of ['Virtual_ARGB_Controller', 'Virtual_Keyboard']) out.push({ k: 'virtual', f: plug + '/virtual/' + f + '.js', params: {}, si: {} });
  out.push({ k: 'terceiro', f: qdir + '/Terceiro.js', vid: 1, pid: 2, params: { nivel: '12' }, si: sys('Placa Ação') });
  return out;
}
function makeIo(c, log) {
  let q = [], ans = null; const hw = { counts: [...(c.counts || [])], swap: c.swap || 0 };
  const rep = (n, o) => { const r = new Array(n).fill(0); for (const k in o) r[k] = o[k]; return r; };
  const io = { failures: 0, close() {}, pause(ms) { log('p', [ms]); },
    write(b) { log('w', b); if (c.silent) return b.length;
      if (c.k === 'msi') { ans = rep(64, { 0: 1, 1: 0x5A }); if (b[1] === 0xB0) ans[2] = 0x15; }
      if (c.k === 'asus') { if (b[1] === 0x82) q.push(rep(65, { 0: 0xEC, 1: 2, 2: 65, 3: 66, 4: 49 })); if (b[1] === 0xB0) q.push(rep(65, { 0: 0xEC, 1: 0x30, 6: c.table[0], 31: c.table[1], 33: c.table[2] })); }
      if (c.k === 'asrock') { const r = rep(64, { 3: b[3] }); if (b[1] === 0x14) [0xFF, hw.counts, hw.swap].forEach((v, i) => { if (b[3] === i + 1) [v].flat().forEach((x, j) => { r[4 + j] = x; }); }); if (b[1] === 0x15 && b[3] === 2) hw.counts = [...b.slice(4, 12)]; if (b[1] === 0x15 && b[3] === 3) hw.swap = b[4]; q.push(r); }
      return b.length; },
    read(n, t) { log('r', [n || 0, t || 0]); if (c.k === 'msi') { const r = ans; ans = null; return r; } if (c.k === 'terceiro') return n ? [1, 2, 3] : null; return q.shift() || null; },
    sendFeature(b) { log('f', b); return b.length; },
    getFeature(id, n) { log('g', [id, n || 0]); if (c.k === 'terceiro') return [id, 9, 8]; const z = id === 0x52 ? c.size : id === 0x50 && c.has50 ? 290 : 0; if (!z) return null; const r = new Array(z).fill(0xEE); r[0] = id; return r; } };
  if (c.k === 'asrock') io.writeReply = b => { io.write(b); return q.shift() || null; };
  return io;
}
function fill(inst, rnd, fx, n) {
  const col = i => fx === 0 ? [rnd() & 255, rnd() & 255, rnd() & 255] : fx === 1 ? [200, 30, 10] : fx === 2 ? [(n * 40) % 256, 0, 0] : [[255, 0, 0], [255, 255, 0], [0, 255, 0], [0, 255, 255], [0, 0, 255], [255, 0, 255]][(n + (fx === 3 ? 0 : i)) % 6];
  const flat = k => { const a = new Uint8Array(k * 3); for (let i = 0; i < k; i++) a.set(col(i), i * 3); return a; }, st = inst.state;
  inst.frame.device = { w: st.size[0], h: st.size[1], data: flat(st.size[0] * st.size[1]) };
  for (const [k, s] of st.subdevices) inst.frame.subs[k] = { w: s.size[0], h: s.size[1], data: flat(s.size[0] * s.size[1]) };
  let j = 0; for (const k of st.channels.keys()) inst.frame.channels[k] = flat([10, 37, 120, 0, 81, 5][j++ % 6]);
}
function runCase(PluginInstance, setClock, c) {
  const out = []; let now = 1.7e12, seed = 1 + (c.pid || 0) * 31 + (c.size || 0);
  const rnd = () => (seed = (seed * 16807) % 2147483647), log = (t, b) => { out.push(t + ' ' + Array.from(b, v => (typeof v === 'number' ? v : String(v))).join(',')); };
  const ep = { path: 'p', vendor_id: c.vid, product_id: c.pid, serial_number: '', interface: 0, usage: 1, usage_page: c.up || 1 }, mem = {};
  const guard = (n, f) => { try { const r = f(); if (r !== undefined) out.push(n + ' = ' + JSON.stringify(r)); } catch (e) { out.push(n + ' ! ' + (/^(Type|Reference|Syntax|Range)Error$/.test(e && e.name) ? e.name : e && e.message)); } };
  let inst; guard('criar', () => { inst = new PluginInstance({ file: c.f, io: makeIo(c, log), endpoint: ep, endpoints: [ep], params: c.params, systemInfo: c.si, memory: { get: k => mem[k], set: (k, v) => { mem[k] = v; } }, log: l => out.push('L ' + l.level + ' ' + l.msg) }); });
  if (!inst) return out.join('\n');
  setClock(inst, () => now);
  guard('valida', () => inst.call('Validate', ep)); guard('init', () => inst.initialize()); guard('desc', () => inst.descriptor());
  for (let n = 0; n < 6; n++) { now += n === 4 ? 2100 : 33; fill(inst, rnd, c.fx || 0, n); if (n === 3) for (const k of inst.state.channels.keys()) { inst.pulse.channels.add(k); break; } else inst.pulse.channels.clear(); guard('render', () => inst.render()); if (n === 1) guard('render', () => inst.render()); }
  guard('param', () => inst.setParam('LightingMode', 'Fixa')); guard('param', () => inst.setParam('nivel', 77)); guard('render', () => inst.render());
  if (inst.has('SaveToDevice')) { guard('salvar', () => inst.call('SaveToDevice', { mode: 'static' })); guard('salvar', () => inst.call('SaveToDevice', { mode: 'auto' })); }
  guard('fim', () => inst.shutdown(!!c.susp));
  return out.join('\n');
}
function bench(PluginInstance, setClock, c, frames, clockMs) {
  let now = 1.7e12, seed = 7, bytes = 0; const rnd = () => (seed = (seed * 16807) % 2147483647);
  const io = makeIo(c, () => {}), w = io.write; let on = false; io.write = b => { bytes += b.length; return on ? b.length : w(b); };
  const ep = { path: 'p', vendor_id: c.vid, product_id: c.pid, interface: 0, usage: 1, usage_page: c.up || 1 };
  const inst = new PluginInstance({ file: c.f, io, endpoint: ep, endpoints: [ep], params: c.params, systemInfo: c.si, log() {} }); setClock(inst, () => now);
  inst.initialize(); on = true; const t = [];
  for (let n = 0; n < frames; n++) { now += 33; fill(inst, rnd, 0, n); const a = clockMs(); inst.render(); t.push(clockMs() - a); }
  t.sort((a, b) => a - b); return { mediaMs: +(t.reduce((a, b) => a + b, 0) / frames).toFixed(3), p99Ms: +t[Math.floor(frames * .99)].toFixed(3), bytes };
}
