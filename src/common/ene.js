'use strict';
// Controlador de LED ENE (o chip do "ASUS Aura" em memórias e placas de vídeo). É o que vai nas memórias RGB que
// anunciam "compatível com Aura Sync" de muitas marcas (ASUS, G.Skill Trident Z RGB, TeamGroup, Geil, Asgard, Kingbank…)
// e nas Radeon ASUS TUF/ROG STRIX das séries RX 6000/7000/9000.
// Mapa de registradores e sequências: levantados pelo projeto OpenRGB (GPL-2.0-or-later) para este mesmo chip.
//
// O chip tem registradores de 16 bits acessados por um "ponteiro":
//   ponteiro  escrita SMBus word no comando 0x00, com os bytes do registrador trocados (alto primeiro no fio)
//   leitura   SMBus byte-data no comando 0x81 (lê o registrador apontado)
//   escrita   SMBus byte-data no comando 0x01 · bloco SMBus no comando 0x03 (até 3 bytes por vez no chip)
// Este módulo só monta a lógica; quem fala com o barramento é o "io" passado pelo chamador:
//   io.readByte(addr)                 SMBus receive byte (-1 = ninguém respondeu)
//   io.readByteData(addr, cmd)        -1 em erro
//   io.writeWordData(addr, cmd, word)
//   io.writeByteData(addr, cmd, val)
//   io.writeBlockData(addr, cmd, bytes)   pode lançar erro: aí as cores vão byte a byte
//   io.atomic?(fn)                    executa fn com o barramento preso (ponteiro + dado sem outro programa no meio)

const REG = {
  DEVICE_NAME: 0x1000,      // texto da versão, 16 bytes
  MICRON_CHECK: 0x1030,     // "Micron" aqui = memória Crucial/Micron com outro firmware: não é para mexer
  CONFIG_TABLE: 0x1C00,     // 64 bytes: quantidade de LEDs e canais
  COLORS_DIRECT: 0x8000,    // cores do modo direto (v1)
  DIRECT: 0x8020,           // 1 = modo direto (cores vindas do app)
  MODE: 0x8021,
  APPLY: 0x80A0,            // 0x01 = aplicar (0xAA = gravar na flash: NUNCA usado aqui)
  SLOT_INDEX: 0x80F8,       // memórias: seleciona o pente pelo slot…
  I2C_ADDRESS: 0x80F9,      // …e troca o endereço dele (só na RAM)
  COLORS_DIRECT_V2: 0x8100  // cores do modo direto (v2)
};
const APPLY_VAL = 0x01;
const MAX_BLOCK = 3;        // o chip aceita blocos de até 3 bytes
const CONFIG_LED_COUNT = 0x02, CONFIG_LED_COUNT_ALT = 0x03;
const CHANNEL_V1 = 0x13, CHANNEL_V2 = 0x1B;
const DRAM_CHANNELS = new Set([0x05, 0x0E, 0x8A]); // canais que o firmware usa para LEDs de memória

// Versões conhecidas do firmware (texto em 0x1000) → onde ficam as cores e a contagem de LEDs
const V1 = { direct: REG.COLORS_DIRECT, channel: CHANNEL_V1, count: CONFIG_LED_COUNT };
const V2 = { direct: REG.COLORS_DIRECT_V2, channel: CHANNEL_V2, count: CONFIG_LED_COUNT };
const VERSIONS = {
  'LED-0116': V1,
  'DIMM_LED-0102': V1,
  'DIMM_LED-0103': V1,
  'AUDA0-E6K5-0101': { ...V2, channel: CHANNEL_V1 },
  'AUMA0-E6K5-0104': V2,
  'AUMA0-E6K5-0105': V2,
  'AUMA0-E6K5-0106': V2,
  'AUMA0-E8K4-0101': V1,
  'AUMA0-E6K5-0107': { ...V2, count: CONFIG_LED_COUNT_ALT },
  'AUMA0-E6K5-1107': { ...V2, count: CONFIG_LED_COUNT_ALT },
  'AUMA0-E6K5-1110': { ...V2, count: CONFIG_LED_COUNT_ALT },
  'AUMA0-E6K5-1111': { ...V2, count: CONFIG_LED_COUNT_ALT },
  'AUMA0-E6K5-1113': { ...V2, count: CONFIG_LED_COUNT_ALT },
  'AUMA0-E6K5-1114': { ...V2, count: CONFIG_LED_COUNT_ALT },
  'AUMA0-E6K5-0008': { ...V2, channel: CHANNEL_V1, count: CONFIG_LED_COUNT_ALT }
};
const MAX_LEDS = 30; // maior área de cores direta do chip (v2: 30 bytes = 10 LEDs; folga para variações)

/** Versão nova que ainda não está na tabela: deduz pela família do texto (mesmo padrão das conhecidas). */
function layoutFor(version) {
  if (VERSIONS[version]) return { ...VERSIONS[version], known: true };
  if (/^DIMM_LED-/.test(version)) return { ...V1, known: false };
  if (/^AUDA0-/.test(version)) return { ...V2, channel: CHANNEL_V1, known: false };
  if (/^AUMA0-E6K5-/.test(version)) return { ...V2, count: CONFIG_LED_COUNT_ALT, known: false };
  return null;
}

/** O valor de 16 bits que vai na escrita "word" do ponteiro (bytes trocados: o alto sai primeiro no fio). */
const pointerWord = reg => ((reg << 8) & 0xFF00) | ((reg >> 8) & 0x00FF);
/** Os mesmos dois bytes como saem no fio, para barramentos de I2C cru (ADL): [alto, baixo]. */
const pointerBytes = reg => [(reg >> 8) & 0xFF, reg & 0xFF];

const atomic = (io, fn) => (io.atomic ? io.atomic(fn) : fn());

function readReg(io, addr, reg) {
  return atomic(io, () => {
    io.writeWordData(addr, 0x00, pointerWord(reg));
    return io.readByteData(addr, 0x81);
  });
}

function writeReg(io, addr, reg, val) {
  atomic(io, () => {
    io.writeWordData(addr, 0x00, pointerWord(reg));
    io.writeByteData(addr, 0x01, val & 0xFF);
  });
}

function writeRegBlock(io, addr, reg, bytes) {
  atomic(io, () => {
    io.writeWordData(addr, 0x00, pointerWord(reg));
    let ok = false;
    try { ok = io.writeBlockData(addr, 0x03, bytes) !== -1; } catch { ok = false; }
    if (!ok) for (const b of bytes) io.writeByteData(addr, 0x01, b & 0xFF); // o chip avança o ponteiro sozinho
  });
}

function readString(io, addr, reg, n = 16) {
  const bytes = [];
  for (let i = 0; i < n; i++) { const v = readReg(io, addr, reg + i); if (v < 0) return null; bytes.push(v); }
  bytes[n - 1] = 0;
  const end = bytes.indexOf(0);
  return String.fromCharCode(...bytes.slice(0, end < 0 ? n : end));
}

/**
 * Tem um chip ENE neste endereço? Só leituras (o ponteiro é um registrador de trabalho do próprio chip).
 * Assinatura: os registradores SMBus 0xA0..0xAF devolvem 0..15. Devolve null ou
 * { version, leds, directReg, channels, dram, known }.
 */
function probe(io, addr) {
  let r = io.readByte(addr);
  if (r < 0) r = io.readByteData(addr, 0x00);
  if (r < 0) return null;
  for (let i = 0xA0; i < 0xB0; i++) if (io.readByteData(addr, i) !== i - 0xA0) return null;
  if (readString(io, addr, REG.MICRON_CHECK) === 'Micron') return null;
  const version = readString(io, addr, REG.DEVICE_NAME);
  if (version === null) return null;
  const layout = layoutFor(version);
  if (!layout) return { version, leds: 0, directReg: 0, channels: [], dram: false, known: false };
  const table = [];
  for (let i = 0; i < 0x23; i++) { const v = readReg(io, addr, REG.CONFIG_TABLE + i); if (v < 0) return null; table.push(v); }
  const leds = table[layout.count];
  const channels = table.slice(layout.channel, layout.channel + 8);
  return {
    version,
    leds: leds > 0 && leds <= MAX_LEDS ? leds : 0,
    directReg: layout.direct,
    channels,
    dram: channels.some(c => DRAM_CHANNELS.has(c)),
    known: layout.known
  };
}

/** Põe o chip em modo direto (cores do app). Volátil: some quando o PC desliga; nada é gravado na flash. */
function setDirect(io, addr, on = true) {
  writeReg(io, addr, REG.DIRECT, on ? 1 : 0);
  writeReg(io, addr, REG.APPLY, APPLY_VAL);
}

/** Cores [r,g,b,...] → bytes na ordem do chip (R, B, G). */
function colorBytes(rgb, leds) {
  const out = [];
  for (let i = 0; i < leds; i++) out.push(rgb[i * 3] | 0, rgb[i * 3 + 2] | 0, rgb[i * 3 + 1] | 0);
  return out;
}

/**
 * Escreve as cores diretas em blocos de 3 bytes. prev (bytes da última escrita) = só os blocos que mudaram.
 * Devolve os bytes escritos (guardar como prev da próxima).
 */
function writeColors(io, addr, directReg, rgb, leds, prev = null) {
  const bytes = colorBytes(rgb, leds);
  for (let off = 0; off < bytes.length; off += MAX_BLOCK) {
    const chunk = bytes.slice(off, off + MAX_BLOCK);
    if (prev && prev.length === bytes.length && chunk.every((b, i) => prev[off + i] === b)) continue;
    writeRegBlock(io, addr, directReg + off, chunk);
  }
  return bytes;
}

module.exports = { REG, APPLY_VAL, MAX_BLOCK, VERSIONS, layoutFor, pointerWord, pointerBytes, readReg, writeReg, writeRegBlock, probe, setDirect, colorBytes, writeColors };
