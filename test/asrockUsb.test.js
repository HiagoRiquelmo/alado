'use strict';
// Placas-mãe ASRock com Polychrome USB (plugins/ASRock_Polychrome_USB.js), sem hardware: uma placa simulada.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { PluginInstance, probePlugin } = require('../src/engine/pluginHost');
const FILE = path.join(__dirname, '..', 'plugins', 'ASRock_Polychrome_USB.js');

/** Responde como o controlador: repete o byte do assunto. stale: respostas de outro programa antes da certa. */
function board({ present = 0xFF, counts = [1, 1, 10, 10, 2, 3, 0x1E, 8], swap = 0, silent = false, stale = 0, leds = {}, params = {}, memory = {}, name = 'B550 Pro4' } = {}) {
  const hw = { counts: [...counts], swap }, out = [];
  let queue = [];
  const answer = b => {
    out.push([...b]);
    if (silent) return;
    const r = new Array(64).fill(0); r[3] = b[3];
    if (b[1] === 0x14) [present, hw.counts, hw.swap].forEach((v, i) => { if (b[3] === i + 1) r.splice(4, [v].flat().length, ...[v].flat()); });
    if (b[1] === 0x15 && b[3] === 2) hw.counts = [...b.slice(4, 12)];
    if (b[1] === 0x15 && b[3] === 3) hw.swap = b[4];
    for (let i = 0; i < stale; i++) { const x = [...r]; x[3] = 0x77; queue.push(x); }
    queue.push(r);
  };
  const io = {
    failures: 0, close() {}, write(b) { answer(b); return b.length; }, read() { return queue.shift() || null; },
    writeReply(b) { assert.equal(b.length, 65); answer(b); return queue.shift() || null; }
  };
  const ep = { path: 'p', vendor_id: 0x26CE, product_id: 0x01A2, interface: 0, usage: 0, usage_page: 1 };
  const inst = new PluginInstance({ file: FILE, io, endpoint: ep, endpoints: [ep], params, systemInfo: { motherboard: name, manufacturer: 'ASRock' }, log() {},
    memory: { get: k => memory[k], set: (k, v) => { memory[k] = v; } } });
  const frame = () => {
    const st = inst.state, solid = (w, h, f) => ({ w, h, data: Uint8Array.from(Array.from({ length: w * h }, (_, i) => f(i)).flat()) });
    inst.frame.device = solid(st.size[0], 1, i => [200 + i, 1, 2]);
    let k = 0;
    for (const n of st.subdevices.keys()) { const v = 100 + k++; inst.frame.subs[n] = solid(3, 3, () => [v, 3, 4]); }
    for (const n of st.channels.keys()) inst.frame.channels[n] = Uint8Array.from(Array.from({ length: leds[n] ?? 10 }, (_, i) => [i + 1, 5, 6]).flat());
  };
  return { inst, out, hw, memory, start() { inst.initialize(); frame(); out.length = 0; inst.render(); return this; } };
}
/** Desfaz os pacotes: os LEDs na ordem em que foram. */
function ledsOf(out) {
  const pk = out.filter(b => b[1] === 0x10 && b[3] === 0xFF);
  pk.forEach((b, i) => { assert.equal(b[4], i ? 0xE4 : 0xE3); assert.equal(b[64], 0x65); });
  assert.equal(pk[0][7], 0xFF);
  const bytes = pk.flatMap((b, i) => (i ? b.slice(5, 62) : b.slice(9, 63)));
  return Array.from({ length: Math.floor(bytes.length / 3) }, (_, i) => bytes.slice(i * 3, i * 3 + 3));
}
const neverSaves = out => assert.ok(out.every(b => b[0] === 0 && b[1] !== 0x12));

test('ASRock USB: zonas da placa, modo direto e cores por LED na sequência certa (verde antes do vermelho)', () => {
  const meta = probePlugin(FILE, {});
  assert.equal(meta.vendorId, 0x26CE);
  const b = board();
  b.inst.initialize();
  assert.deepEqual(b.out.slice(0, 3).map(x => [x[1], x[3]]), [[0x14, 1], [0x14, 2], [0x14, 3]]); // primeiro só lê
  assert.deepEqual(b.out.filter(x => x[1] === 0x10).map(x => [x[3], x[4]]), [0, 1, 2, 3, 4, 5, 7].map(z => [z, 0x0F]));
  const d = b.inst.descriptor();
  assert.equal(d.name, 'ASRock B550 Pro4');
  assert.deepEqual([...d.ledNames], ['Chipset 1', 'Chipset 2', 'Painel traseiro 1', 'Painel traseiro 2', 'Painel traseiro 3']);
  assert.deepEqual(d.subdevices.map(s => s.name), ['12V 1', '12V 2']);
  assert.deepEqual(d.channels.map(c => c.name), ['ARGB 1', 'ARGB 2', 'ARGB 3 / Áudio']);
  neverSaves(b.out);
  const l = ledsOf(b.start().out);
  assert.deepEqual(l[0], [3, 100, 4]); assert.deepEqual(l[1], [3, 101, 4]);
  assert.deepEqual(l[2], [5, 1, 6]); assert.deepEqual(l[11], [5, 10, 6]); assert.deepEqual(l[12], [5, 1, 6]);
  assert.deepEqual(l[22], [1, 200, 2]); assert.deepEqual(l[26], [1, 204, 2]);
  assert.deepEqual(l[27], [5, 1, 6]); assert.deepEqual(l[34], [5, 8, 6]);
  assert.ok(l.length >= 300 + 2 + 5 + 8); // sequência no tamanho máximo
  assert.deepEqual(l[45], [0, 0, 0]);
});

test('ASRock USB: quadro igual não é reenviado; fita maior aumenta a contagem uma vez, sem usar o valor "não existe"', () => {
  const b = board({ leds: { 'ARGB 1': 30, 'ARGB 2': 4, 'ARGB 3 / Áudio': 100 } }).start();
  assert.deepEqual(b.hw.counts, [1, 1, 31, 10, 2, 3, 0x1E, 100]);
  const l = ledsOf(b.out);
  assert.deepEqual(l[31], [5, 30, 6]); assert.deepEqual(l[32], [0, 0, 0]); assert.deepEqual(l[33], [5, 1, 6]);
  assert.deepEqual(l[37], [0, 0, 0]);
  b.out.length = 0; b.inst.render();
  assert.equal(b.out.length, 0);
});

test('ASRock USB: troca de vermelho/verde de fábrica é desligada em uso, lembrada e devolvida ao fechar', () => {
  const b = board({ swap: 0b00110001 }).start();
  assert.equal(b.hw.swap, 0);
  const l = ledsOf(b.out);
  assert.deepEqual(l[0], [100, 3, 4]); assert.deepEqual(l[1], [3, 101, 4]); assert.deepEqual(l[22], [200, 1, 2]);
  // app encerrado à força: a placa responde 0, mas o valor guardado continua valendo
  const again = board({ swap: 0, memory: b.memory }).start();
  assert.deepEqual(ledsOf(again.out)[0], [100, 3, 4]);
  again.out.length = 0; again.inst.shutdown(false);
  assert.equal(again.hw.swap, 0b00110001);
  const fixed = again.out.filter(x => x[1] === 0x10);
  assert.ok(fixed.length === 7 && fixed.every(x => x[4] === 0x01));
  assert.deepEqual(fixed[0].slice(5, 8), [100, 3, 4]);
  neverSaves(again.out);
});

test('ASRock USB: ordem de cor, cor fixa e suspensão', () => {
  const b = board({ params: { LightingMode: 'Fixa', fixedColor: '#0a141e', argbOrder: 'GRB' } }).start();
  const l = ledsOf(b.out);
  assert.deepEqual(l[0], [20, 10, 30]); assert.deepEqual(l[2], [10, 20, 30]);
  b.out.length = 0; b.inst.shutdown(true);
  assert.ok(ledsOf(b.out).every(c => c.join() === '0,0,0'));
});

test('ASRock USB: sem resposta ou sem zonas, nada é escrito; resposta de outro programa é descartada', () => {
  for (const o of [{ silent: true }, { present: 0 }]) {
    const b = board(o);
    assert.throws(() => b.inst.initialize(), /nada foi alterado/);
    assert.ok(b.out.every(x => x[1] === 0x14));
    b.inst.render(); b.inst.shutdown(false);
    assert.ok(b.out.every(x => x[1] === 0x14));
  }
  const b = board({ stale: 2 }).start();
  assert.equal(b.inst.state.channels.size, 3);
});
