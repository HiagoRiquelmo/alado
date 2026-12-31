// Roda o auxiliar original (src/smbus/helper.js) em cada caso, com o PC simulado, e grava casos + resultado.
// uso: electron(como Node) auxiliar.cjs <cópia do original> <saída>
const fs = require('fs'), path = require('path'), net = require('net'), Module = require('module');
const [src, out] = process.argv.slice(2).map(p => path.resolve(p)), sim = require('./simulado.cjs'), M = path.join(src, 'build/pawnio/modules');
const sizes = ['SmbusPIIX4.bin', 'SmbusI801.bin'].map(f => fs.statSync(path.join(M, f)).size);
let cur, seed = 5; const rnd = n => (seed = (seed * 16807) % 2147483647) % n, pick = a => a[rnd(a.length)], bytes = n => Array.from({ length: n }, () => rnd(256));
const load = Module._load, winsys = require(path.join(src, 'src/common/winsys.js'));
Module._load = function (n, ...r) {
  if (n === './pawnio') return { PawnIO: class { constructor() { return new cur.sim.PawnIO(); } }, SmbusMutex: class { constructor() { return new cur.sim.SmbusMutex(); } } };
  if (n === '../common/winsys') return { ...winsys, regValue: async (_, k) => cur.spec.board[k === 'BaseBoardManufacturer' ? 0 : 1] || null };
  return load.call(this, n, ...r);
};
process.exit = c => { cur.exit = c; };
const { runHelper } = require(path.join(src, 'src/smbus/helper.js'));

const PIDS = [0x100, 0x101, 0x200, 0x201, 0x300, 0x301, 0x400, 0x401, 0x600, 0x601, 0x800, 0x801, 0x810, 0x811, 0x700, 0x701, 0x900, 0x901, 0x910, 0x911, 0xA00, 0xA01, 0xA10, 0xA11, 0xB00, 0xB01, 0xC00];
const VERS = ['LED-0116', 'DIMM_LED-0102', 'DIMM_LED-0103', 'AUDA0-E6K5-0101', 'AUMA0-E6K5-0104', 'AUMA0-E6K5-0105', 'AUMA0-E6K5-0106', 'AUMA0-E8K4-0101', 'AUMA0-E6K5-0107', 'AUMA0-E6K5-1107', 'AUMA0-E6K5-1110', 'AUMA0-E6K5-1111', 'AUMA0-E6K5-1113', 'AUMA0-E6K5-1114', 'AUMA0-E6K5-0008', 'DIMM_LED-0199', 'AUDA0-NOVA', 'AUMA0-E6K5-9999', 'OUTRA', ''];
const cor = (addr, pid, o = {}) => { const info = bytes(32); info[2] = pid & 255; info[3] = pid >> 8; return { type: 'corsair', addr, id43: 0x1A + rnd(3), id44: pick([1, 3, 4]), info, ...o }; };
const ene = (addr, version, slot, o = {}) => { const table = bytes(64); table[2] = 1 + rnd(12); table[3] = 1 + rnd(12); if (rnd(2)) table[0x13 + rnd(16)] = pick([5, 0xE, 0x8A]); return { type: 'ene', addr, version, slot, table, ...o }; };
const asr = (version, sz) => ({ type: 'asrock', addr: 0x6A, version, sizes: sz });
const B450 = ['ASRock', 'B450 Pro4'], cases = [], add = (name, chips, o = {}) => cases.push({ name, ports: [chips, o.aux || []], sizes, board: ['ASUSTeK', 'ROG'], steps: [], ...o });
for (let i = 0; i < PIDS.length; i += 8) add('corsair ' + i, PIDS.slice(i, i + 8).map((p, k) => cor((i / 8 & 1 ? 0x58 : 0x18) + k, p)));
add('corsair estranhas', [cor(0x18, 0x700, { badCrc: true }), cor(0x19, 0x700, { id43: 0x20 }), cor(0x1A, 0x700, { id44: 2 }), cor(0x58, 0x777)]);
add('dois tipos', [cor(0x19, 0x900), cor(0x1B, 0x900), ene(0x77, 'AUDA0-E6K5-0101', 1)]);
for (const k of [0, 8, 16]) add('ene ' + k, VERS.slice(k, k + 8).map((v, i) => ene(0x77, v, i, { noBlock: i % 3 === 2 })));
add('ene em 4F memória', [ene(0x4F, 'AUMA0-E6K5-0104', 0, { table: Array.from({ length: 64 }, (_, i) => (i === 2 ? 4 : i === 0x1D ? 0x8A : 0x85)) })]);
add('ene em 4F placa', [ene(0x4F, 'AUMA0-E6K5-0104', 0, { table: new Array(64).fill(0x15) })]);
add('ene micron, 0 e 31 leds', [ene(0x70, 'DIMM_LED-0103', 0, { micron: true }), ene(0x71, 'DIMM_LED-0103', 0, { table: new Array(64).fill(0) }), ene(0x72, 'DIMM_LED-0103', 0, { table: new Array(64).fill(31) }), ene(0x73, 'DIMM_LED-0103', 0, { table: new Array(64).fill(30) })]);
add('outro em 0x77', [{ type: 'plain', addr: 0x77, value: 0x12 }, { type: 'plain', addr: 0x70, value: 3 }]);
add('sem endereço livre', [0x70, 0x71, 0x72, 0x73, 0x74, 0x75, 0x76, 0x4F, 0x66, 0x67, 0x39, 0x3A, 0x3B, 0x3C, 0x3D].map(a => ({ type: 'plain', addr: a, value: 1 })).concat(ene(0x77, 'LED-0116', 0)));
for (const [v, s] of [[[1, 5], null], [[2, 10], [1, 1, 4, 0, 0, 8]], [[2, 11], [101, 0, 0, 0, 0, 0]], [[2, 1], [0, 0, 0, 0, 0, 0]], [[3, 1], [1, 0, 2, 0, 0, 30]], [[3, 2], [2, 1, 3, 1, 2, 0]], [[3, 3], [31, 0, 0, 0, 0, 0]], [[2, 9], [255, 255, 255, 255, 255, 255]], [[2, 9], [1, 1]], [[2, 9], null], [[4, 1], [1, 1, 1, 1, 1, 1]], [[2], [1, 1, 1, 1, 1, 1]], [[1, 2, 3], null]])
  for (const o of [{ aux: [asr(v, s)] }, { chips: [asr(v, s)], noAux: true }, { chips: [asr(v, s)], refuse: ['PIIX4'] }]) add(`asrock ${v} ${s} ${o.aux ? 'aux' : o.noAux ? 'sem aux' : 'intel'}`, o.chips || [cor(0x18, 0x100)], { board: B450, ...o });
add('asrock ninguém', [], { board: B450 }); add('asrock maiúsculas', [asr([2, 1], [1, 0, 0, 0, 0, 0])], { board: ['ASROCK INC.', ''] }); add('outra marca com 6A', [asr([2, 1], [1, 0, 0, 0, 0, 0])]);
for (const e of [2, 3, 5, 32]) for (const lang of ['pt-BR', 'en']) add(`driver erro ${e} ${lang}`, [], { openError: e, lang });
add('módulos recusados', [], { refuse: ['PIIX4', 'I801'], lang: 'es' }); add('sem módulos', [], { noModules: true });
for (let i = 0; i < 70; i++) { // sorteio de aparelhos com falhas no meio: sem resposta e barramento ocupado
  const chips = [], from = rnd(2) ? 0x18 : 0x58; for (let k = rnd(5); k > 0; k--) chips.push(cor(from + k, pick(PIDS))); for (let k = rnd(4); k > 0; k--) chips.push(ene(0x77, pick(VERS), k, { noBlock: !rnd(4) }));
  const spans = (n, max, len) => Array.from({ length: n }, () => { const a = rnd(max); return [a, a + 1 + rnd(len)]; }), z = Array.from({ length: 6 }, () => pick([0, 1, 1, 2, 5]));
  add('sorteio ' + i, chips, { board: rnd(2) ? B450 : ['X', 'Y'], aux: rnd(2) ? [asr([1 + rnd(3), rnd(20)], z)] : [], nak: spans(rnd(5), 1500, 6), busy: rnd(3) ? [] : spans(1 + rnd(2), 1800, 3), refuse: rnd(6) ? [] : ['PIIX4'] });
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
function client(port) { const s = net.connect(port, '127.0.0.1'), c = { s, got: [], closed: false }; let b = ''; s.on('data', d => { b += d; let i; while ((i = b.indexOf('\n')) >= 0) { c.got.push(JSON.parse(b.slice(0, i))); b = b.slice(i + 1); } }); s.on('close', () => { c.closed = true; }); s.on('error', () => {}); return c; }
const until = async f => { for (let i = 0; i < 2000 && !f(); i++) await sleep(5); };
(async () => {
  fs.rmSync(out, { recursive: true, force: true });
  const results = [];
  for (const spec of cases) {
    cur = { spec, sim: sim(spec) }; const dir = path.join(out, 'node', String(results.length));
    fs.mkdirSync(path.join(dir, 'pawnio/modules'), { recursive: true }); if (!spec.noModules) for (const f of ['SmbusPIIX4.bin', 'SmbusI801.bin']) fs.copyFileSync(path.join(M, f), path.join(dir, 'pawnio/modules', f));
    if (spec.lang) fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ app: { language: spec.lang } }));
    await runHelper({ dataDir: dir, exe: 'x', taskArgs: '', register: false, installDriver: null });
    const conn = path.join(dir, 'smbus.json'); await until(() => fs.existsSync(conn) && fs.statSync(conn).size > 20); const { port, token } = JSON.parse(fs.readFileSync(conn));
    const c = client(port); c.s.write(JSON.stringify({ cmd: 'auth', token }) + '\n'); await until(() => c.got.length); const dimms = c.got[0].dimms;
    // roteiro: cores cheias, a mesma, uma mudança pequena, lotes com repetição, entradas estranhas, nova busca, cores
    const full = d => bytes(d.leds * 3), line = o => JSON.stringify(o) + '\n', steps = spec.steps; let last = dimms.map(full);
    steps.push(dimms.map((d, i) => line({ cmd: 'colors', addr: d.addr, rgb: last[i] })).join('')); steps.push(steps[0]);
    last = last.map(x => x.map((v, i) => (i % 7 === 3 ? 255 - v : v))); steps.push(dimms.map((d, i) => line({ cmd: 'colors', addr: d.addr, rgb: full(d) }) + line({ cmd: 'colors', addr: d.addr, rgb: last[i] })).join(''));
    steps.push('lixo\n{"cmd":"colors"}\n{"cmd":"colors","addr":80,"rgb":[1]}\n{"cmd":"outro"}\n[]\n5\n' + dimms.map(d => line({ cmd: 'colors', addr: d.addr, rgb: 'abc' }) + line({ cmd: 'colors', addr: d.addr, rgb: [-5, 300, 1.9, '12', null, 'x', true, 4294967297, 1e300, [7], {}, -0.5] })).join(''));
    steps.push(dimms.map(d => line({ cmd: 'colors', addr: d.addr, rgb: bytes(120) })).join('') + 'DETECT' + dimms.map(d => line({ cmd: 'colors', addr: d.addr, rgb: full(d) })).join('')); steps.push(steps[0]);
    for (const s of steps) { const h = c.got.filter(m => m.type === 'hello').length; c.s.write(s.replace('DETECT', '{"cmd":"detect"}\n')); if (s.includes('DETECT')) await until(() => c.got.filter(m => m.type === 'hello').length > h); await sleep(45); }
    results.push({ io: cur.sim.log, replies: c.got, log: fs.readFileSync(path.join(dir, 'logs/memoria.log'), 'utf8').split('\n').map(l => l.slice(27).replace(/local \d+$/, 'local N')) });
    c.s.destroy();
  }
  // porta do soquete: quem não se identifica cai
  const dir = path.join(out, 'node', String(results.length - 1)), { port, token } = JSON.parse(fs.readFileSync(path.join(dir, 'smbus.json'))), gate = [];
  for (const first of [line => line, () => '{"cmd":"colors","addr":24,"rgb":[1]}\n', () => 'oi\n{"cmd":"auth","token":"x"}\n', () => JSON.stringify({ cmd: 'auth', token: 'z'.repeat(48) }) + '\n', () => '{"cmd":"auth","token":5}\n', () => '', () => 'x'.repeat(1100000), () => '\n\n' + JSON.stringify({ cmd: 'auth', token }) + '\n']) { const c = client(port), t = Date.now(); const m = first(''); if (m) c.s.write(m); await until(() => c.closed || c.got.length); gate.push([c.got.length, c.closed, Math.round((Date.now() - t) / 1000)]); c.s.destroy(); }
  fs.writeFileSync(path.join(out, 'casos.json'), JSON.stringify({ cases, results, gate, modules: M })); console.log(cases.length, 'casos', results.reduce((a, r) => a + r.io.length, 0), 'operações', JSON.stringify(gate)); process.reallyExit(0);
})();
