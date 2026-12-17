'use strict';
// Alado — memórias RGB com controlador ENE ("compatível com ASUS Aura Sync"): ASUS, Asgard, G.Skill, TeamGroup,
// Geil, Kingbank e outras marcas que usam o mesmo chip. Protocolo em src/common/ene.js.
//
// Como esses pentes aparecem no SMBus: ao ligar o PC, TODOS respondem no endereço 0x77. Para falar com cada um, o app
// troca o endereço de cada pente (pelo slot) para um endereço livre da lista abaixo — exatamente como o OpenRGB faz.
// A troca é volátil (vale até o PC desligar) e é o único comando escrito durante a detecção.
// Segurança: nunca toca 0x50–0x57 (SPD) nem 0x36/0x37 (página do SPD da DDR4); nada é gravado na flash do chip.
const ene = require('../common/ene');
const { sleepSync } = require('../common/sleepSync');

const DEFAULT_ADDR = 0x77;
const ADDRESSES = [0x70, 0x71, 0x72, 0x73, 0x74, 0x75, 0x76, 0x77, 0x4F, 0x66, 0x67, 0x39, 0x3A, 0x3B, 0x3C, 0x3D];
// Em placas-mãe ASUS antigas o próprio controlador Aura da placa (também ENE) fica em 0x4F: lá só vale se for memória
const SHARED_WITH_BOARD = new Set([0x4F]);

/** "io" do ene.js em cima do barramento PawnIO (ponteiro + dado com o barramento preso). */
function busIo(bus) {
  return {
    readByte: a => bus.readByte(a),
    readByteData: (a, c) => bus.readByteData(a, c),
    writeWordData: (a, c, w) => bus.writeWordData(a, c, w),
    writeByteData: (a, c, v) => bus.writeByteData(a, c, v),
    writeBlockData: (a, c, b) => bus.writeBlockData(a, c, b),
    atomic: fn => bus.locked(fn)
  };
}

/** Assinatura do ENE, só leituras: os registradores SMBus 0xA0..0xAF devolvem 0..15. */
function looksEne(bus, addr) {
  for (let i = 0xA0; i < 0xB0; i++) if (bus.readByteData(addr, i) !== i - 0xA0) return false;
  return true;
}

/**
 * Pentes ainda no endereço de fábrica (0x77) ganham um endereço livre cada. Mesmo algoritmo do OpenRGB
 * (DetectENESMBusDRAMControllers), com uma trava a mais: só escreve em 0x77 se lá responder um chip ENE de verdade.
 */
function remap(bus, io, log) {
  let idx = -1;
  for (let slot = 0; slot < 8; slot++) {
    if (bus.readByte(DEFAULT_ADDR) < 0) break; // ninguém mais em 0x77
    if (!looksEne(bus, DEFAULT_ADDR)) { log('Memória ENE: o que responde em 0x77 não é um chip ENE; nada foi alterado'); break; }
    let free = false;
    while (++idx < ADDRESSES.length) {
      if (bus.readByte(ADDRESSES[idx]) < 0) { free = true; break; }
    }
    if (!free) { log('Memória ENE: sem endereço livre para trocar'); break; }
    log(`Memória ENE: slot ${slot} → 0x${ADDRESSES[idx].toString(16)}`);
    try {
      ene.writeReg(io, DEFAULT_ADDR, ene.REG.SLOT_INDEX, slot);
      ene.writeReg(io, DEFAULT_ADDR, ene.REG.I2C_ADDRESS, ADDRESSES[idx] << 1);
    } catch (e) { log('Memória ENE: troca de endereço falhou: ' + e.message); break; }
    sleepSync(2);
  }
}

/** Procura pentes ENE. exclude: endereços já tomados por outro controlador (ex.: Corsair). */
function detect(bus, log = () => {}, exclude = new Set()) {
  const io = busIo(bus);
  const found = [];
  try { remap(bus, io, log); } catch (e) { log('Memória ENE: ' + e.message); }
  for (const addr of ADDRESSES) {
    if (exclude.has(addr)) continue;
    let info = null;
    try { info = ene.probe(io, addr); } catch (e) { log(`Memória ENE 0x${addr.toString(16)}: ${e.message}`); }
    sleepSync(1);
    if (!info) continue;
    if (!info.leds) { log(`Chip ENE em 0x${addr.toString(16)} com firmware "${info.version}" sem LEDs conhecidos: ignorado`); continue; }
    if (SHARED_WITH_BOARD.has(addr) && !info.dram) { log(`Chip ENE em 0x${addr.toString(16)} ("${info.version}") não é de memória (placa-mãe?): ignorado`); continue; }
    const dimm = {
      kind: 'ene', addr, vendor: 'ENE', name: 'Memória RGB (Aura Sync)', leds: info.leds,
      directReg: info.directReg, firmware: info.version, pid: null, direct: false, prev: null
    };
    found.push(dimm);
    log(`Memória encontrada em 0x${addr.toString(16)}: ENE "${info.version}"${info.known ? '' : ' (versão nova, deduzida)'} (${info.leds} LEDs)`);
  }
  return found;
}

/** Cores diretas no pente. rgb: [r,g,b,...]. A 1ª vez (e depois de uma falha) liga o modo direto. */
function setColors(bus, dimm, rgb) {
  const io = busIo(bus);
  try {
    if (!dimm.direct) { ene.setDirect(io, dimm.addr, true); dimm.direct = true; dimm.prev = null; }
    dimm.prev = ene.writeColors(io, dimm.addr, dimm.directReg, rgb, dimm.leds, dimm.prev);
  } catch (e) {
    dimm.direct = false; dimm.prev = null; // na próxima: modo direto de novo e todas as cores
    throw e;
  }
}

module.exports = { detect, setColors, ADDRESSES };
