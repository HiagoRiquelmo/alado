// Motor original com um auxiliar simulado: grava o roteiro, as mensagens do motor e o que o auxiliar recebeu.
// uso: electron(como Node) motor.cjs <cópia do original> <saída> [ritmo]
const fs = require('fs'), path = require('path'), net = require('net'), { EventEmitter } = require('events');
const [src, out] = process.argv.slice(2, 4).map(p => path.resolve(p)), rate = process.argv[4] === 'ritmo';
fs.mkdirSync(out, { recursive: true }); const conn = path.join(out, 'node-smbus.json'); fs.rmSync(conn, { force: true });
const port = process.parentPort = new EventEmitter(), msgs = [], got = [], steps = [], sleep = ms => new Promise(r => setTimeout(r, ms));
port.postMessage = m => msgs.push(JSON.parse(JSON.stringify(m)));
require(path.join(src, 'src/engine/engine.js'));
let srv, sock, hello;
const actions = {
  listen: () => new Promise(r => { srv = net.createServer(s => { sock = s; let b = ''; s.on('error', () => {}); s.on('data', d => { b += d; let i; while ((i = b.indexOf('\n')) >= 0) { const l = b.slice(0, i); b = b.slice(i + 1); got.push(l); const m = JSON.parse(l); if (m.cmd !== 'colors') s.write(hello); } }); }).listen(0, '127.0.0.1', () => { fs.writeFileSync(conn, JSON.stringify({ port: srv.address().port, token: 'abc' })); r(); }); }),
  hello: s => { hello = s; }, say: s => { sock.write(s); }, drop: () => { fs.rmSync(conn); srv.close(); sock.destroy(); }
};
const act = async (name, arg, ms = 60) => { steps.push({ act: name, arg, ms }); await actions[name](arg); await sleep(ms); };
const send = async (type, payload, ms = 150) => { steps.push({ type, payload, ms }); const p = JSON.parse(JSON.stringify(payload)); if (p.ram) p.ram.connFile &&= conn; port.emit('message', { data: { type, payload: p }, ports: [] }); await sleep(ms); };
let seed = 9; const rnd = () => (seed = (seed * 16807) % 2147483647) & 255, fill = (n, v) => Array.from({ length: n * 3 }, (_, i) => (v === undefined ? rnd() : typeof v === 'function' ? v(i) : v)), g = (w, h, v) => ({ w, h, data: fill(w * h, v) });
const J = o => JSON.stringify(o) + '\n', D = (addr, leds, o = {}) => ({ addr, name: 'Corsair Vengeance RGB DDR5', leds, firmware: '1.2.3.4', pid: 1792, kind: 'corsair', vendor: 'Corsair', ...o });
const board = { addr: 0x6A, name: 'ASRock B450 Pro4', leds: 6, firmware: '3.1', pid: null, kind: 'asrock', vendor: 'ASRock', zones: [{ role: 'header1', n: 0 }, { role: 'audio', n: 1 }, { role: 'audio', n: 2 }, { role: 'chipset', n: 0 }, { role: 'header2', n: 2 }, { role: 'argb', n: 0 }] };
const dimms = [D(0x19, 10), D(0x1B, 10), D(0x70, 5, { name: 'Memória RGB (Aura Sync)', vendor: 'ENE', kind: 'ene', firmware: 'AUDA0-E6K5-0101' }), board];
const frame = (v, only) => { const f = { 'ram:19': { device: g(1, 10, v), subs: {}, channels: {} }, 'ram:1b': { device: g(1, 10, v), subs: {}, channels: {} }, 'ram:70': { device: g(1, 5, v), subs: {}, channels: {} }, 'ram:6a': { device: g(3, 1, v), subs: { header1: g(3, 3, v), header22: g(3, 3, v), argb: g(3, 3, v) }, channels: {} } }; if (only) for (const k in f) if (!only.includes(k)) delete f[k]; return f; };
(async () => {
  await act('hello', J({ type: 'hello', bus: 'PIIX4', error: null, dimms }));
  await send('init', { deviceSettings: { 'ram:6a': { params: { argbOrder: 'BGR' } }, 'ram:1b': { enabled: false } }, systemInfo: {}, language: 'pt-BR', noHardware: true, pluginFolders: [], virtualDevices: false, ram: { enabled: true, connFile: 'x' } }, 300);
  if (rate) { // efeito a 30 quadros/s: quantas gravações cada pente recebe
    await act('listen'); await send('rescan', {}, 400); await send('setEnabled', { id: 'ram:1b', enabled: true });
    const run = async (what, f) => { await act('hello', what); steps.push({ mark: what }); got.push('#' + what); // o ritmo vem de outra thread, exato como o da janela: os temporizadores deste processo ficam como no app
      await new Promise(done => { let i = 0; const w = new (require('worker_threads').Worker)('const {parentPort:p}=require("worker_threads"),t=performance.now();for(let i=0;i<180;i++){while(performance.now()<t+i*100/3);p.postMessage(0)}', { eval: true }); w.on('message', () => { send('frame', frame(f(i++)), 100 / 3); if (i === 180) done(); }); }); await sleep(400); steps.at(-1).ms += 400; };
    await run('aleatório', () => undefined); await run('transição lenta', i => 20 + (i >> 1)); await run('transição média', i => 10 + i % 40 * 6); await run('parado', () => 77);
  } else {
    await act('listen'); await send('frame', frame(1), 100); await send('rescan', {}, 500);
    await send('frame', frame(), 250); await send('frame', frame(100), 100); await send('frame', frame(102), 80); await send('frame', frame(103), 600); await send('frame', frame(109), 40); await send('frame', frame(110), 500); await send('frame', frame(110), 300); await send('frame', frame(110), 300);
    await send('frame', frame(i => i * 3 & 255), 300); await send('setParam', { id: 'ram:6a', name: 'headerOrder', value: 'GRB' }, 300); await send('setParam', { id: 'ram:6a', name: 'argbOrder', value: 'nada' }, 300);
    await act('say', J({ type: 'error', addr: 0x19, error: 'ocupado' }), 200); await act('say', J({ type: 'error', addr: 0x19, error: 'ocupado' }), 700); await act('say', J({ type: 'error', addr: 0x99, error: 'x' }) + 'lixo\n' + J({ type: 'outro' }), 100);
    await sleep(2600); steps.at(-1).ms += 2600; await send('frame', frame(200), 400);
    await send('setEnabled', { id: 'ram:1b', enabled: true }, 300); await send('setEnabled', { id: 'ram:19', enabled: false }, 200); await send('frame', frame(10), 300); await send('setEnabled', { id: 'ram:19', enabled: true }, 300);
    await send('hardwareSave', { id: 'ram:19', mode: 'static' }); await send('hardwareSave', { id: 'ram:6a' }); await send('pulse', { id: 'ram:19', ms: 200 }, 200); await send('getLogs', { id: 'ram:19' }); await send('clearLogs', { id: 'ram:19' });
    await send('config', { language: 'en' }, 200); await act('hello', J({ type: 'hello', bus: 'I801', error: null, dimms: dimms.slice(1, 3) })); await send('reload', { id: 'ram:19' }, 500);
    await act('hello', J({ type: 'hello', bus: 'I801', error: 'Falhou', dimms: [] })); await send('ramRedetect', {}, 300); await act('hello', J({ type: 'hello', bus: 'PIIX4', dimms: [{ addr: 24, name: 'Sem dados', leds: 0 }, { ...board, zones: [{ role: 'board', n: 0 }] }] })); await send('ramRedetect', {}, 300); await send('frame', frame(50), 300);
    await act('hello', J({ type: 'hello', bus: 'PIIX4', error: null, dimms })); await act('drop', null, 400); await act('listen', null, 5600); await send('frame', frame(60), 400);
    await send('config', { ram: { enabled: false, connFile: 'x' } }, 300); await send('config', { ram: { enabled: true, connFile: 'x' } }, 500); await send('usbChanged', {}, 200);
    await send('shutdown', { suspending: true }, 400); await send('frame', frame(70), 200); await send('resume', {}, 600); await send('frame', frame(80), 300); await send('shutdown', {}, 400);
  }
  fs.writeFileSync(path.join(out, rate ? 'ritmo.json' : 'motor.json'), JSON.stringify({ steps, msgs, got })); console.log(steps.length, 'passos,', msgs.length, 'mensagens,', got.length, 'linhas no auxiliar'); process.exit(0);
})();
