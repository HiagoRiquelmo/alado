'use strict';
// Controlador ENE (memórias "Aura Sync" e Radeon ASUS) e placas AMD, sem hardware: um chip ENE simulado no barramento.
const test = require('node:test');
const assert = require('node:assert/strict');
const ene = require('../src/common/ene');
const eneDram = require('../src/smbus/eneDram');
const amdCtl = require('../src/engine/gpu/amdControllers');
const cards = require('../src/engine/gpu/amdCards.json').cards;

/** Chip ENE: registradores de 16 bits por ponteiro, como o firmware real (ver ene.js). */
function eneChip({ slot = 0, version = 'DIMM_LED-0103', leds = 5, channel = 0x8A } = {}) {
  const regs = new Map();
  const put = (reg, bytes) => bytes.forEach((b, i) => regs.set(reg + i, b));
  put(ene.REG.DEVICE_NAME, [...Buffer.from(version), 0]);
  const v = ene.layoutFor(version);
  const table = new Array(64).fill(0);
  if (v) { table[v.count] = leds; table[v.channel] = channel; }
  put(ene.REG.CONFIG_TABLE, table);
  return { slot, regs, pointer: 0 };
}

/**
 * Barramento SMBus simulado com a mesma interface do SmbusBus (bus.js). Endereço sem ninguém: leitura -1, escrita
 * lança erro (como o módulo PawnIO). Todo pente ENE começa em 0x77; a troca de endereço segue o slot selecionado.
 */
function fakeBus({ dimms = [], others = {} } = {}) {
  const at = new Map(); // endereço → chip
  const unmapped = [...dimms];
  const touched = new Set();
  const chipsAt = addr => (addr === 0x77 ? [...unmapped] : at.has(addr) ? [at.get(addr)] : []);
  const need = addr => { touched.add(addr); const c = chipsAt(addr); if (!c.length && !(addr in others)) throw new Error(`NAK 0x${addr.toString(16)}`); return c; };
  const writeData = (addr, chips, v) => {
    for (const c of chips) {
      c.regs.set(c.pointer, v);
      if (addr === 0x77 && c.pointer === ene.REG.I2C_ADDRESS && c.regs.get(ene.REG.SLOT_INDEX) === c.slot) {
        unmapped.splice(unmapped.indexOf(c), 1); at.set(v >> 1, c);
      }
      c.pointer++;
    }
  };
  return {
    touched, at, writes: [],
    locked: fn => fn(),
    readByte(addr) { touched.add(addr); return chipsAt(addr).length || addr in others ? 0 : -1; },
    readByteData(addr, cmd) {
      touched.add(addr);
      if (addr in others) return others[addr];
      const [c] = chipsAt(addr);
      if (!c) return -1;
      if (cmd >= 0xA0 && cmd < 0xB0) return cmd - 0xA0;
      if (cmd === 0x81) return c.regs.get(c.pointer) ?? 0;
      return 0;
    },
    writeWordData(addr, cmd, word) { for (const c of need(addr)) if (cmd === 0x00) c.pointer = ((word & 0xFF) << 8) | (word >> 8); },
    writeByteData(addr, cmd, v) { const c = need(addr); this.writes.push([addr, cmd, v]); if (cmd === 0x01) writeData(addr, c, v); },
    writeBlockData(addr, cmd, bytes) { const c = need(addr); this.writes.push([addr, cmd, ...bytes]); if (cmd === 0x03) for (const b of bytes) writeData(addr, c, b); }
  };
}

test('ENE: versão do firmware decide onde ficam as cores e quantos LEDs', () => {
  assert.equal(ene.layoutFor('DIMM_LED-0103').direct, 0x8000);
  assert.equal(ene.layoutFor('AUDA0-E6K5-0101').direct, 0x8100);
  assert.equal(ene.layoutFor('AUMA0-E6K5-0107').count, 0x03);
  assert.equal(ene.layoutFor('DIMM_LED-0199').known, false); // versão nova da mesma família: deduzida
  assert.equal(ene.layoutFor('XYZ'), null);
  assert.equal(ene.pointerWord(0x8020), 0x2080);
  assert.deepEqual(ene.pointerBytes(0x8020), [0x80, 0x20]);
});

test('memória ENE (ex.: Asgard): dois pentes em 0x77 ganham endereços e são achados, sem tocar o SPD', () => {
  const bus = fakeBus({ dimms: [eneChip({ slot: 0 }), eneChip({ slot: 2 })] });
  const log = [];
  const found = eneDram.detect(bus, m => log.push(m));
  // mesmo algoritmo do OpenRGB: o slot 1 vazio também "gasta" um endereço livre (0x71)
  assert.deepEqual(found.map(d => d.addr), [0x70, 0x72]);
  assert.ok(found.every(d => d.leds === 5 && d.directReg === 0x8000 && d.kind === 'ene'));
  for (let a = 0x50; a <= 0x57; a++) assert.ok(!bus.touched.has(a), `SPD 0x${a.toString(16)} tocado`);
  assert.ok(!bus.touched.has(0x36) && !bus.touched.has(0x37));
  // segunda busca (app reaberto): já remapeados, nada é trocado de novo
  bus.writes.length = 0;
  assert.deepEqual(eneDram.detect(bus).map(d => d.addr), [0x70, 0x72]);
  assert.equal(bus.writes.length, 0);
});

test('memória ENE: modo direto na 1ª cor e depois só os blocos que mudaram (ordem R, B, G)', () => {
  const bus = fakeBus({ dimms: [eneChip({ slot: 0, version: 'AUDA0-E6K5-0101', leds: 2 })] });
  const [dimm] = eneDram.detect(bus);
  const chip = bus.at.get(dimm.addr);
  eneDram.setColors(bus, dimm, [10, 20, 30, 40, 50, 60]);
  assert.equal(chip.regs.get(ene.REG.DIRECT), 1);
  assert.equal(chip.regs.get(ene.REG.APPLY), 1);
  assert.deepEqual([0, 1, 2, 3, 4, 5].map(i => chip.regs.get(0x8100 + i)), [10, 30, 20, 40, 60, 50]);
  bus.writes.length = 0;
  eneDram.setColors(bus, dimm, [10, 20, 30, 41, 50, 60]); // só o 2º LED mudou
  assert.deepEqual(bus.writes, [[dimm.addr, 0x03, 41, 60, 50]]);
});

test('memória ENE: outro aparelho respondendo em 0x77 não recebe nenhuma escrita', () => {
  const bus = fakeBus({ others: { 0x77: 0x12 } });
  const log = [];
  assert.equal(eneDram.detect(bus, m => log.push(m)).length, 0);
  assert.equal(bus.writes.length, 0);
  assert.ok(log.some(m => /não é um chip ENE/.test(m)));
});

test('memória ENE: chip da placa-mãe em 0x4F não vira pente; firmware desconhecido é ignorado', () => {
  const board = eneChip({ version: 'AUMA0-E6K5-0104', leds: 4, channel: 0x85 }); // canal de I/O traseiro
  const bus = fakeBus();
  bus.at.set(0x4F, board);
  assert.equal(eneDram.detect(bus).length, 0);
  const bus2 = fakeBus({ dimms: [eneChip({ version: 'OUTRA-COISA' })] });
  assert.equal(eneDram.detect(bus2).length, 0);
});

test('Gigabyte Fusion2 (RX 7600 GAMING OC): pacote de modo antes de cada cor, como o OpenRGB', () => {
  const fam = amdCtl.FAMILIES.gigabyteFusion2;
  const c = [[1, 2, 3], [4, 5, 6], [7, 8, 9], [10, 11, 12], [13, 14, 15]];
  const ops = fam.frame(0x55, c, null).map(o => o.raw);
  assert.equal(ops.length, 10);
  for (let z = 0; z < 5; z++) {
    assert.deepEqual(ops[z * 2], [0x88, 0x01, 0x02, 0x63, 0x00, z + 1, 0, 0]);
    assert.ok([0xB0, 0xB1, 0x40].includes(ops[z * 2 + 1][0]));
  }
  assert.deepEqual(ops[1], [0xB0, 0x01, 1, 2, 3, 4, 5, 6]);
  assert.deepEqual(ops[9], [0x40, 13, 14, 15, 5, 0, 0, 0]);
  // só a zona 3 mudou: modo + cor só dela
  const p = c.map(x => [...x]); const c2 = c.map(x => [...x]); c2[2] = [0, 0, 0];
  assert.deepEqual(fam.frame(0x55, c2, p).map(o => o.raw), [[0x88, 0x01, 0x02, 0x63, 0x00, 3, 0, 0], [0xB1, 0x01, 0, 0, 0, 0, 0, 0]]);
  assert.ok(cards.some(k => k.family === 'gigabyteFusion2' && k.dev === '0x7480' && k.subDevice === '0x240B'));
});

/** Barramento ADL simulado (interface do amdAdl.bus) por cima de um chip ENE, como numa Radeon ASUS TUF. */
function adlOverEne(chip, addr = 0x67) {
  const bus = fakeBus(); bus.at.set(addr, chip);
  const log = [];
  return {
    log,
    readByte: a => bus.readByte(a),
    readByteData: (a, r) => bus.readByteData(a, r),
    writeWordData: (a, r, w) => { try { bus.writeWordData(a, r, w); return 0; } catch { return -1; } },
    writeBlock(a, reg, bytes) {
      log.push([reg, ...bytes]);
      try {
        if (reg === 0x00) bus.writeWordData(a, 0, bytes[0] | (bytes[1] << 8));
        else if (reg === 0x01) bus.writeByteData(a, 1, bytes[0]);
        else if (reg === 0x03) bus.writeBlockData(a, 3, bytes.slice(1, 1 + bytes[0]));
        return 0;
      } catch { return -1; }
    },
    rawWrite: () => -1
  };
}

test('Radeon ASUS (ENE pela ADL): sonda lê os LEDs do chip e o controlador liga o modo direto e manda as cores', async () => {
  const chip = eneChip({ version: 'AUMA0-E6K5-0107', leds: 2, channel: 0x88 });
  const bus = adlOverEne(chip);
  const card = { name: 'ASUS TUF Radeon RX 7800 XT Gaming OC', family: 'ene', addr: 0x67 };
  const res = amdCtl.FAMILIES.ene.verify(bus, 0x67);
  assert.deepEqual({ leds: res.leds, directReg: res.directReg }, { leds: 2, directReg: 0x8100 });
  const ctl = amdCtl.controller(bus, { ...card, ...res });
  assert.equal(ctl.leds, 2);
  ctl.set([[255, 0, 1], [2, 3, 4]]);
  await new Promise(r => setTimeout(r, 30));
  assert.equal(chip.regs.get(ene.REG.DIRECT), 1);
  assert.deepEqual([0, 1, 2, 3, 4, 5].map(i => chip.regs.get(0x8100 + i)), [255, 1, 0, 2, 4, 3]);
  assert.ok(cards.filter(k => k.family === 'ene').length >= 26);
});

test('controlador AMD: falha refaz o init e tenta de novo; muitas falhas seguidas avisam para refazer a busca', async () => {
  let fail = 2;
  const writes = [];
  const bus = { rawWrite: (a, b) => { writes.push(b); return fail-- > 0 ? -1 : 0; }, writeBlock: () => 0 };
  const ctl = amdCtl.controller(bus, { family: 'gigabyteFusion2', addr: 0x55 });
  ctl.set([[1, 2, 3]]);
  await new Promise(r => setTimeout(r, 100));
  assert.equal(writes.at(-2)[0], 0x88); // terminou com modo + cor completos
  let fatal = 0;
  const dead = amdCtl.controller({ rawWrite: () => -1, writeBlock: () => -1 }, { family: 'gigabyteFusion2', addr: 0x55 });
  dead.onError(() => {}); dead.onFatal(() => fatal++);
  dead.set([[1, 2, 3]]);
  await new Promise(r => setTimeout(r, 9000));
  assert.equal(fatal, 1);
  assert.equal(dead.dead, true);
});
