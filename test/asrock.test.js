'use strict';
// Placa-mãe ASRock (Polychrome no SMBus), sem hardware: um controlador simulado em 0x6A.
const test = require('node:test');
const assert = require('node:assert/strict');
const asrock = require('../src/smbus/asrockBoard');
const { detectBoard } = require('../src/smbus/helper');
const { SmbusBus } = require('../src/smbus/bus');

const B450 = { manufacturer: 'ASRock', product: 'B450 Pro4' };
/** Controlador simulado: guarda a cor de cada zona/LED escolhido, como o firmware. */
function fakeBus({ version = [2, 10], sizes = [1, 1, 4, 0, 0, 8] } = {}) {
  const bus = {
    reads: 0, writes: [], colors: {}, modes: {}, select: null, fail: false,
    readBlockData(addr, reg) { bus.reads++; assert.equal(addr, 0x6A); return version && (reg === 0x00 ? version : reg === 0x33 ? sizes : null); },
    writeBlockData(addr, reg, bytes) {
      if (bus.fail) throw new Error('ocupado');
      assert.equal(addr, 0x6A);
      assert.ok([0x30, 0x31, 0x32, 0x11, 0x34].includes(reg), `registrador 0x${reg.toString(16)} não pode ser escrito`);
      bus.writes.push([reg, ...bytes]);
      if (reg === 0x31) bus.select = bytes[0];
      else if (reg === 0x30) bus.modes[bus.select] = bytes[0];
      else if (reg === 0x11 || reg === 0x34) bus.colors[bus.select] = bytes;
    }
  };
  return bus;
}

test('ASRock v1: zonas da placa, modo fixo uma vez e depois só o que mudou', () => {
  const bus = fakeBus();
  const dev = asrock.detect(bus, B450);
  assert.equal(bus.writes.length, 0); // a busca só lê
  assert.equal(dev.name, 'ASRock B450 Pro4');
  assert.equal(dev.firmware, '2.10');
  assert.deepEqual(dev.zones.map(z => z.role), ['header1', 'header2', 'chipset', 'argb']);
  asrock.setColors(dev, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  assert.deepEqual(bus.modes, { 0: 0x11, 1: 0x11, 2: 0x11, 5: 0x11 });
  assert.deepEqual(bus.colors, { 0: [1, 2, 3], 1: [4, 5, 6], 2: [7, 8, 9], 5: [10, 11, 12] });
  bus.writes.length = 0;
  asrock.setColors(dev, [1, 2, 3, 4, 5, 6, 70, 8, 9, 10, 11, 12]);
  assert.deepEqual(bus.writes, [[0x31, 2], [0x11, 70, 8, 9]]);
});

test('ASRock v2 e ASR LED: endereçamento e registrador de cor de cada família', () => {
  const v2 = fakeBus({ version: [3, 1], sizes: [1, 0, 2, 0, 0, 30] });
  const dev = asrock.detect(v2, B450);
  assert.deepEqual(dev.zones, [{ role: 'header1', n: 0 }, { role: 'audio', n: 1 }, { role: 'audio', n: 2 }, { role: 'argb', n: 0 }]);
  asrock.setColors(dev, [1, 1, 1, 2, 2, 2, 3, 3, 3, 4, 4, 4]);
  assert.deepEqual(v2.colors, { 0: [1, 1, 1], 1: [2, 2, 2], 2: [3, 3, 3], 0x19: [4, 4, 4] });
  assert.ok(v2.writes.every(w => w[0] !== 0x11));
  const old = fakeBus({ version: [1, 5] });
  const led = asrock.detect(old, B450);
  assert.equal(led.leds, 1);
  asrock.setColors(led, [9, 8, 7]);
  assert.deepEqual(old.colors, { 0: [9, 8, 7] });
});

test('ASRock B450 Pro4 de verdade (firmware 2.11, tabela 101/0/0/0/0/0): é aceita, com os três conectores', () => {
  const bus = fakeBus({ version: [2, 11], sizes: [101, 0, 0, 0, 0, 0] });
  const log = [];
  const [dev] = detectBoard(fakeBus({ version: null }), () => bus, B450, m => log.push(m));
  assert.equal(dev.firmware, '2.11');
  assert.deepEqual(dev.zones.map(z => z.role), ['header1', 'header2', 'argb']);
  asrock.setColors(dev, [255, 0, 0, 0, 255, 0, 0, 0, 255]);
  assert.deepEqual(bus.modes, { 0: 0x11, 1: 0x11, 5: 0x11 });
  assert.deepEqual(bus.colors, { 0: [255, 0, 0], 1: [0, 255, 0], 5: [0, 0, 255] });
  assert.equal(log.length, 1);
  assert.match(log[0], /101\/0\/0\/0\/0\/0/);
});

test('ASRock: leitura que falha é repetida; e o registro não diz que ninguém respondeu quando respondeu', () => {
  const flaky = fakeBus(), read = flaky.readBlockData;
  let n = 0;
  flaky.readBlockData = (...a) => (n++ % 2 ? read(...a) : null);
  assert.equal(asrock.detect(flaky, B450).firmware, '2.10');
  const run = o => { const log = []; assert.deepEqual(detectBoard(fakeBus({ version: null }), () => fakeBus(o), B450, m => log.push(m)), []); return log.join(); };
  assert.match(run({ version: null }), /nenhum controlador/);
  assert.doesNotMatch(run({ sizes: null }), /nenhum controlador/);
  assert.match(run({ version: [3, 1], sizes: [101, 0, 0, 0, 0, 0] }), /não faz sentido \[101,0,0,0,0,0\]/);
});

test('ASRock: outra marca não é nem consultada; versão ou tabela estranha não vira placa', () => {
  const asus = fakeBus();
  assert.equal(asrock.detect(asus, { manufacturer: 'ASUSTeK COMPUTER INC.', product: 'X' }), null);
  assert.equal(asus.reads, 0);
  for (const o of [{ version: null }, { version: [9, 9] }, { version: [2] }, { sizes: [255, 255, 255, 255, 255, 255] }, { sizes: null }, { sizes: [0, 0, 0, 0, 0, 0] }]) {
    const bus = fakeBus(o);
    assert.equal(asrock.detect(bus, B450), null);
    assert.equal(bus.writes.length, 0);
  }
});

test('ASRock: depois de uma falha, o modo e todas as cores vão de novo', () => {
  const bus = fakeBus({ sizes: [1, 0, 0, 0, 0, 0] });
  const dev = asrock.detect(bus, B450);
  asrock.setColors(dev, [1, 2, 3]);
  bus.fail = true;
  assert.throws(() => asrock.setColors(dev, [4, 5, 6]));
  bus.fail = false; bus.writes.length = 0;
  asrock.setColors(dev, [4, 5, 6]);
  assert.deepEqual(bus.writes, [[0x32, 0], [0x31, 0], [0x30, 0x11], [0x31, 0], [0x11, 4, 5, 6]]);
});

test('ASRock: barramento auxiliar primeiro, o principal depois; erro não derruba nada', () => {
  const main = fakeBus(), aux = fakeBus();
  assert.equal(detectBoard(main, () => aux, B450, () => {})[0].bus, aux);
  assert.equal(main.reads, 0);
  assert.equal(detectBoard(main, () => null, B450, () => {})[0].bus, main);
  assert.equal(detectBoard(main, () => { throw new Error('x'); }, B450, () => {})[0].bus, main);
  assert.deepEqual(detectBoard(fakeBus({ version: null }), () => null, B450, () => {}), []);
  let opened = false;
  assert.deepEqual(detectBoard(main, () => { opened = true; return aux; }, { manufacturer: 'ASUS', product: '' }, () => {}), []);
  assert.equal(opened, false);
});

test('SMBus: leitura em bloco no formato de cada módulo (AMD a partir do byte 1, Intel do byte 8)', () => {
  for (const [kind, at] of [['PIIX4', 1], ['I801', 8]]) {
    const bus = new SmbusBus();
    bus.kind = kind; bus.mutex = { lock: () => true, unlock() {} };
    const raw = Buffer.alloc(40); raw[0] = 2; raw[at] = 2; raw[at + 1] = 10;
    bus.dev = { execute: () => Array.from({ length: 5 }, (_, i) => raw.readBigInt64LE(i * 8)) };
    assert.deepEqual([...bus.readBlockData(0x6A, 0)], [2, 10], kind);
    bus.dev = { execute() { throw new Error('NAK'); } };
    assert.equal(bus.readBlockData(0x6A, 0), null);
  }
});

test('ASRock no motor: vira placa-mãe com conectores à parte, cores na ordem das zonas e troca de ordem de cor', t => {
  const protocol = require('../src/smbus/protocol');
  const real = protocol.connectHelper, file = require.resolve('../src/engine/providers/ram');
  let on; const out = [];
  protocol.connectHelper = (_f, h) => { on = h; return { send: m => out.push(m), close() {} }; };
  delete require.cache[file];
  const { create } = require(file);
  t.after(() => { protocol.connectHelper = real; delete require.cache[file]; });
  const state = { devices: new Map(), settings: { 'ram:6a': { params: { headerOrder: 'GRB' } } }, frames: {} };
  const p = create({ state, send() {}, t: (k, v) => (v ? `${k} ${v.n}` : k), isEnabled: () => true, publish() {}, pushDevices() {}, removeProvider() { state.devices.clear(); }, toggle() {} });
  p.configure({ ram: { enabled: true, connFile: 'x' } });
  on.onMessage({ type: 'hello', bus: 'PIIX4', dimms: [
    { addr: 0x58, name: 'Vengeance', leds: 2, kind: 'corsair' },
    { addr: 0x6A, name: 'ASRock B450 Pro4', vendor: 'ASRock', leds: 2, kind: 'asrock', zones: [{ role: 'header1', n: 0 }, { role: 'chipset', n: 0 }] }] });
  const [ram, board] = [...state.devices.values()];
  assert.equal(ram.desc.deviceType, 'ram');
  assert.equal(board.desc.deviceType, 'motherboard');
  assert.equal(board.desc.name, 'ASRock B450 Pro4');
  assert.deepEqual(board.desc.ledPositions, [[0, 0]]);
  assert.deepEqual(board.desc.subdevices.map(s => s.name), ['header1']);
  assert.equal(p.hardwareSave(board).reason, 'board');
  board.id === 'ram:6a' || (board.params = { headerOrder: 'GRB' });
  const px = (w, h, rgb) => ({ w, h, data: Uint8Array.from(Array.from({ length: w * h }, () => rgb).flat()) });
  state.frames[board.id] = { device: px(1, 1, [7, 8, 9]), subs: { header1: px(3, 3, [1, 2, 3]) } };
  p.render(1000);
  assert.deepEqual(out.filter(m => m.addr === 0x6A).map(m => m.rgb), [[2, 1, 3, 7, 8, 9]]);
  state.frames[board.id].device = px(1, 1, [200, 8, 9]); board.fresh = true;
  p.render(1050); // antes dos 100 ms da placa
  assert.equal(out.length, 1);
  p.render(1110);
  assert.equal(out.length, 2);
});
