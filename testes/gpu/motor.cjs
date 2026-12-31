// Motor original com placas de vídeo e fitas WLED simuladas: grava o roteiro, as mensagens, o log e cada chamada ao driver.
// uso: electron(como Node) motor.cjs <cópia do original> <pasta das DLLs falsas> <saída> <cenário>
const fs = require('fs'), path = require('path'), Module = require('module'), { EventEmitter } = require('events');
const [src, dlls, out] = process.argv.slice(2, 5).map(p => path.resolve(p)), scene = process.argv[5];
const koffi = require(path.join(src, 'node_modules/koffi')), load = Module._load, semDll = scene === 'semdriver', dll = path.join(dlls, scene === 'antigo' ? 'falso_antigo.dll' : 'falso.dll');
const fake = { ...koffi, load: n => { if (/nvapi64|atiadlxx/i.test(n)) { if (semDll) throw new Error('sem DLL'); return koffi.load(dll); } return koffi.load(n); } };
Module._load = function (n, ...r) { return n === 'koffi' ? fake : load.call(this, n, ...r); };
const lib = koffi.load(dll), cmd = lib.func('void sim_cmd(const char *s)'), take = lib.func('int sim_take(_Out_ uint8_t *b, int n)');
const port = process.parentPort = new EventEmitter(), msgs = [], logs = [], steps = [], udp = [], web = [], sleep = ms => new Promise(r => setTimeout(r, ms));
for (const k of ['log', 'error']) console[k] = (...a) => logs.push(k + ' ' + a.join(' '));
port.postMessage = m => msgs.push(JSON.parse(JSON.stringify(m)));
require(path.join(src, 'src/engine/engine.js'));
const sim = (...l) => { for (const c of l) { steps.push({ sim: c, ms: 0 }); cmd(c); } };
const send = async (type, payload = {}, ms = 200) => { steps.push({ type, payload, ms }); port.emit('message', { data: { type, payload: JSON.parse(JSON.stringify(payload)) }, ports: [] }); await sleep(ms); };
const wait = async ms => { steps.push({ sim: '', ms }); await sleep(ms); };
let seed = 11; const rnd = () => (seed = (seed * 16807) % 2147483647) >> 7 & 255;
const devices = () => msgs.filter(m => m.type === 'devices').at(-1).payload;
const frame = (f, only) => Object.fromEntries(devices().filter(d => !only || only(d)).map(d => { const w = d.descriptor.size[0]; return [d.id, { device: { w, h: 1, data: Array.from({ length: w }, (_, i) => f(i, d)).flat() }, subs: {}, channels: {} }]; }));
const any = () => [rnd(), rnd(), rnd()], flat = c => () => c;
const init = (o = {}) => send('init', { deviceSettings: {}, systemInfo: {}, language: 'pt-BR', noHardware: false, pluginFolders: [], virtualDevices: false, ...o }, 700);
const cards = require(path.join(src, 'src/engine/gpu/amdCards.json')).cards, H = s => s.slice(2).padStart(4, '0'), pnp = c => `PCI\\VEN_1002&DEV_${H(c.dev)}&SUBSYS_${H(c.subDevice)}${H(c.subVendor)}&REV_C1\\6&2F`;
const eneV = ['AUMA0-E6K5-0107', 'AUMA0-E8K4-0101', 'AUMA0-E6K5-0008', 'AUDA0-E6K5-0101', 'AUMA0-E6K5-9999'];
const chip = (i, c, k = i) => { const a = c.addr.slice(2); return { sapphireV1: `regs|${i}|${a}|00=01`, sapphireV3: `regs|${i}|${a}|10=01`, redDevilV1: `regs|${i}|${a}|90=010500`, redDevilV2: `regs|${i}|${a}|82=01${k % 2 ? '05' : '32'}00`, asusAura: `regs|${i}|${a}|20=15;21=89`, msi: `regs|${i}|${a}|22=00`, gigabyteFusion2: `giga|${i}|${a}|ab,10,1,2`, ene: `ene|${i}|${a}|${eneV[k % 5]}||${1 + k % 9}|${2 + k % 11}` }[c.family]; };
const by = f => cards.find(c => c.family === f), amd = (i, c, asic = 0) => `amd|${i}|${i + 3}|${pnp(c)}|${asic}`;
const idOf = c => `gpu:amd:${H(c.subVendor)}${H(c.subDevice)}:${H(c.dev)}`.toLowerCase();
async function every(pick) { // todas as placas da lista ao mesmo tempo
  const groups = new Map(); for (const c of cards) { const k = pnp(c); groups.set(k, [...(groups.get(k) || []), c]); }
  let i = 0; for (const g of groups.values()) { const c = g[pick ? g.length - 1 : 0]; sim(amd(i, c), chip(i, c)); i++; }
  await init(); await send('frame', frame(any), 2600); await send('frame', frame(flat([9, 200, 30])), 1500); await send('frame', frame(flat([9, 200, 30])), 1000);
  const base = frame(i => (i % 3 ? [9, 200, 30] : any())); await send('frame', base, 2500); await send('frame', base, 1200); await send('frame', base, 3500); // 3 s parado: reenvia tudo
  await send('rescan', {}, 1000); await send('frame', frame(flat([0, 0, 0])), 1500);
}
const scenes = {
  cartas0: () => every(0), cartas1: () => every(1),
  async nvidia() {
    sim('nv|NVIDIA GeForce RTX 4090|268410de|16f310de|1,1,3', 'nv|Sem cor|22|33|2,4,7', 'nv|Sem LEDs|2204|44|', 'nv|Cheia|abc|def|' + Array.from({ length: 40 }, (_, i) => 1 + i % 4).join(','), 'nv|Igual|1|2|1', 'nv|Igual 2|1|2|3', amd(5, by('ene'), 2));
    await init({ deviceSettings: { 'gpu:nv:def:abc': { enabled: false } } });
    const N = 'gpu:nv:16f310de:268410de'; await send('hardwareSave', { id: N }); await send('frame', frame(any), 300); await send('frame', frame(flat([1, 2, 3])), 300); await send('frame', frame(flat([1, 2, 3])), 300); await wait(400); await send('frame', frame(flat([1, 2, 3])), 300);
    await send('hardwareSave', { id: N, mode: 'static' }); await send('hardwareSave', { id: N, mode: 'x' }); await send('setEnabled', { id: 'gpu:nv:def:abc', enabled: true }, 300); await send('frame', frame(any), 300); await send('setEnabled', { id: N, enabled: false }, 300); await send('frame', frame(any), 300); await send('setEnabled', { id: N, enabled: true }, 300);
    sim('setfail|-1'); await send('frame', frame(flat([7, 7, 7])), 1000); await send('frame', frame(flat([7, 7, 7])), 300); await send('hardwareSave', { id: N }); sim('setfail|0'); await send('frame', frame(flat([7, 7, 7])), 1000); await send('frame', frame(flat([7, 7, 7])), 300);
    sim('getfail|-1'); await send('frame', frame(flat([8, 7, 7])), 300); await send('rescan', {}, 300); sim('getfail|0'); await send('rescan', {}, 300); await send('config', { language: 'en' }); await send('setParam', { id: N, name: 'a', value: 1 }); await send('pulse', { id: N, ms: 100 }); await send('getLogs', { id: N }); await send('reload', { id: N }, 300);
    sim('enumfail|1'); await send('reload', { id: N }, 300); await send('reload', { id: N }, 300); await send('rescan', {}, 300); sim('nvclear', 'nv|Outra|5|6|1'); await send('reload', { id: N }, 300); await send('rescan', {}, 300); await send('config', { noHardware: true }); await send('rescan', {}, 300); await send('config', { noHardware: false }); await send('shutdown', { suspending: true }); await send('resume', {}, 300); await send('frame', frame(any), 300); await send('shutdown');
  },
  async amd() {
    const f = ['sapphireV1', 'redDevilV1', 'ene', 'gigabyteFusion2', 'msi'].map(by); f.forEach((c, i) => sim(amd(i, c), chip(i, c, 0)));
    sim(`amd|9|3|${pnp(by('asusAura'))}|0`, 'amd|10|40|PCI\\VEN_10DE&DEV_1234&SUBSYS_00000000|0', 'amd|11|41|nada|0', 'amd|12|42|PCI\\VEN_1002&DEV_73BF&SUBSYS_00011002|0', 'amd|13|42|PCI\\VEN_1002&DEV_73BF&SUBSYS_00021002|0');
    await init({ deviceSettings: { [idOf(f[4])]: { enabled: false } } }); await send('frame', frame(any), 900); const [S, , E] = f.map(idOf);
    await send('setEnabled', { id: S, enabled: false }, 300); await send('frame', frame(any), 900); await send('setEnabled', { id: S, enabled: true }, 400); await send('setEnabled', { id: idOf(f[4]), enabled: true }, 400); await send('hardwareSave', { id: S, mode: 'static' }); await send('config', { language: 'es' }, 200); await send('reload', { id: E }, 400); await send('frame', frame(any), 900);
    sim('fail|0|1', 'fail|2|2'); await send('frame', frame(any), 900); sim('fail|0|4'); await send('frame', frame(any), 3500); await send('frame', frame(flat([5, 5, 5])), 900); // falhas passageiras: refaz o início; da 3ª em diante mostra o erro e espera 1 s
  },
  async fatal() {
    const a = by('sapphireV3'), b = by('ene'); sim(amd(0, a), chip(0, a), amd(1, b), chip(1, b, 0)); await init(); await send('frame', frame(any), 500);
    sim('fail|0|-1'); await send('frame', frame(any), 8600); sim('fail|0|0'); await wait(2600); await send('frame', frame(any), 600); sim('fail|1|-1'); await send('frame', frame(any), 9500); await send('frame', frame(any), 400); sim('fail|1|0'); await send('rescan', {}, 500); await send('frame', frame(any), 600);
  },
  async sonda() { // chips que não são o que a lista diz, e o que só responde depois
    const X = { sapphireV1: '05=00', redDevilV1: '90=010600', redDevilV2: '82=010600', asusAura: '20=15;21=88', msi: '21=00' }; let i = 0; for (const k in X) { const c = by(k); sim(amd(i, c), `regs|${i}|${c.addr.slice(2)}|${X[k]}`); i++; }
    const g = by('gigabyteFusion2'), e = cards.filter(c => c.family === 'ene'); sim(amd(20, g), `giga|20|${g.addr.slice(2)}|ab,ab,ab,ab`, amd(21, e[0]), `ene|21|67|OUTRO-1||5|5`, amd(22, e[1]), `ene|22|67|AUMA0-E6K5-0107|Micron|5|5`, amd(23, e[2]), `ene|23|67|AUMA0-E6K5-0107||5|99`, amd(24, e[3]), `ene|24|67|AUMA0-E6K5-0107||5|0`);
    await init(); await send('frame', frame(any), 2000); const s = by('sapphireV1'); sim(chip(0, s)); await wait(3500); await send('frame', frame(any), 6000); sim('nvclear', 'amdclear', amd(0, s), chip(0, s)); await wait(4500); await send('frame', frame(any), 500);
  },
  async tarde() { sim('createfail|2', amd(0, by('msi')), chip(0, by('msi')), 'nvinit|-1', 'nv|N|1|2|1'); await init(); await wait(15500); await send('frame', { [idOf(by('msi'))]: { device: { w: 3, h: 1, data: Array(9).fill(50) }, subs: {}, channels: {} } }, 500); await wait(20500); await send('rescan', {}, 500); },
  async semdriver() { await init(); await wait(5500); await send('rescan'); },
  async antigo() { sim('noillum', 'nv|N|1|2|1', amd(0, by('msi'), 2), chip(0, by('msi'))); await init(); await send('frame', frame(any), 400); },
  async desligado() { sim('nv|N|1|2|1', amd(0, by('msi')), chip(0, by('msi'))); await init({ noHardware: true }); await send('rescan'); },
  async ritmo() {
    const f = ['sapphireV1', 'redDevilV1', 'ene'].map(by); f.forEach((c, i) => sim(amd(i, c), chip(i, c, 0))); sim('nv|N|1|2|1,1'); await init({ wled: [{ host: '127.0.0.1', name: 'A', ledCount: 60 }] });
    for (const fps of [30, 60]) { sim('mark|' + fps); udp.push('#' + fps); steps.push({ sim: '', ms: 0, mark: '' + fps }); const n = fps * 8; await new Promise(done => { const w = new (require('worker_threads').Worker)(`const {parentPort:p}=require("worker_threads"),t=performance.now();for(let i=0;i<${n};i++){while(performance.now()<t+i*1000/${fps});p.postMessage(i)}`, { eval: true }); w.on('message', i => { send('frame', frame(any), 1000 / fps); if (i === n - 1) done(); }); }); await wait(900); }
  },
  async wled() {
    const L = [{ host: '127.0.0.1', name: 'Mesa', ledCount: 1000 }, { host: 'localhost', name: '', ledCount: 7 }, { host: '127.0.0.3', ledCount: '5', name: null }, { host: 'nao-existe.invalid', name: 'Fora', ledCount: 3 }, { host: '', ledCount: 3 }, { host: '127.0.0.4', ledCount: 0 }, null, { host: '127.0.0.5', name: 'Grande', ledCount: 9000 }, { host: '127.0.0.3', name: 'Repetida', ledCount: 6 }];
    await init({ wled: L, noHardware: true, deviceSettings: { 'wled:127_0_0_5': { enabled: false } } }); const M = 'wled:127_0_0_1';
    await act('web', ['200', '200', '200']); await send('hardwareSave', { id: M }); await send('frame', frame(any), 300); await send('frame', frame(any), 300); const s = frame(flat([10, 21, 32])); await send('frame', s, 300); await send('frame', s, 700); await send('frame', s, 300);
    await send('hardwareSave', { id: M, mode: 'rainbow' }, 700); await act('web', ['200', '500']); await send('hardwareSave', { id: M, mode: 'breathe' }, 700); await act('web', ['302', '200', '200', '204']); await send('hardwareSave', { id: M, mode: 'nada' }, 900); await act('web', ['200', 'fecha']); await send('hardwareSave', { id: M }, 900); await act('web', ['trava']); await send('hardwareSave', { id: M }, 4600); await send('hardwareSave', { id: 'wled:nao-existe_invalid' }, 1500);
    await send('frame', frame(any), 2600); await send('frame', frame(any), 1000); await send('setEnabled', { id: M, enabled: false }, 300); await send('frame', frame(any), 300); await send('setEnabled', { id: M, enabled: true }, 300); await send('setEnabled', { id: 'wled:127_0_0_5', enabled: true }, 300); await send('config', { language: 'en' }, 300); await send('reload', { id: M }, 600); await send('pulse', { id: M, ms: 50 }); await send('setParam', { id: M, name: 'x', value: 1 }); await send('rescan', {}, 300);
    await send('config', { wled: L.slice(0, 2) }, 400); await send('frame', frame(any), 300); await send('shutdown', { suspending: true }); await send('resume', {}, 300); await send('frame', frame(any), 300); await send('config', { wled: [] }, 300); await send('config', { wled: null }, 300); await send('shutdown');
  }
};
let answers = []; const act = async (name, arg) => { steps.push({ act: name, arg, ms: 0 }); answers = [...arg]; };
(async () => {
  if (['wled', 'ritmo'].includes(scene)) {
    for (const ip of ['127.0.0.1', '127.0.0.3', '127.0.0.5']) { const s = require('dgram').createSocket({ type: 'udp4', recvBufferSize: 1 << 20 }); s.on('message', b => udp.push(ip + ' ' + b.toString('hex'))); await new Promise((r, x) => { s.on('error', x); s.bind(21324, ip, r); }); }
    const h = require('http').createServer((q, r) => { let b = ''; q.on('data', d => { b += d; }); q.on('end', () => { web.push(`${q.method} ${q.url} ${q.headers['content-type'] || '-'} ${b}`); const a = answers.shift(); if (a === 'trava') return; if (a === 'fecha') return q.socket.destroy(); r.writeHead(+a, a === '302' ? { Location: '/json/outro' } : {}); r.end(a === '204' ? undefined : '{"success":true}'); }); }); await new Promise((r, x) => { h.on('error', x); h.listen(80, '127.0.0.1', r); });
  }
  await scenes[scene](); const b = Buffer.alloc(1 << 20); let calls = ''; for (let n; (n = take(b, b.length)) > 0;) calls += b.toString('latin1', 0, n);
  fs.mkdirSync(out, { recursive: true }); fs.writeFileSync(path.join(out, scene + '.json'), JSON.stringify({ steps, msgs, logs, udp, web, calls: calls.split('\n').filter(Boolean) }));
  process.stdout.write(`${scene}: ${steps.length} passos, ${msgs.length} mensagens, ${calls.split('\n').length - 1} chamadas ao driver, ${udp.length} pacotes, ${web.length} pedidos\n`); process.exit(0);
})().catch(e => { process.stdout.write(`${scene}: FALHOU ${e.stack}\n`); process.exit(1); });
