'use strict';
// Alado — LEDs e conectores RGB de placas-mãe ASRock (Polychrome SYNC / ASR LED) pelo SMBus.
// É o caso da B450 Pro4 e da maioria das ASRock AM4/LGA1151: nelas a iluminação não aparece como aparelho USB.
//
// Protocolo (fatos de hardware conferidos com o projeto OpenRGB; implementação própria). Controlador no endereço 0x6A,
// sempre com transferências em bloco:
//   0x00 → [maior, menor] versão do firmware. O número maior diz a família: 1 = ASR LED · 2 = Polychrome v1 · 3 = v2
//   0x33 → 6 contagens de LEDs: conector RGB 1, conector RGB 2, três zonas da placa, conector endereçável
//   0x30 ← modo (0x11 = cor fixa) · 0x31 ← zona/LED escolhido · 0x32 ← 0 ("todas iguais" desligado, só na v1)
//   cor: v1 e ASR LED escrevem em 0x11; v2 em 0x34
// Nas AM4 o controlador fica no barramento auxiliar do chipset (0x0B20), e não no das memórias (0x0B00).
// Segurança: só é procurado em placa da ASRock (o SMBIOS diz o fabricante), a busca só faz leituras e os registradores
// de configuração da placa (0x33 tamanhos, 0x35 ordem de cor) nunca são escritos.
const ADDRESS = 0x6A;
const REG = { VERSION: 0x00, MODE: 0x30, SELECT: 0x31, SET_ALL: 0x32, SIZES: 0x33, COLOR_V2: 0x34 };
const STATIC = 0x11; // modo "cor fixa" e, na v1 e no ASR LED, também o registrador da cor
const FAMILIES = { 1: 'ASR LED', 2: 'Polychrome v1', 3: 'Polychrome v2' };
const ARGB_LED_V2 = 0x19; // na v2 o conector endereçável inteiro é este "LED"
const MAX_ZONE_LEDS = 30; // acima disso a contagem de uma zona da placa não é confiável
const HEADER_ZONES = [0, 1, 5]; // conectores RGB 1, RGB 2 e endereçável

// papel de cada uma das 6 posições do registrador 0x33 (o nome traduzido é dado pelo motor)
const ZONES = {
  2: ['header1', 'header2', 'chipset', 'io', 'audio', 'argb'],
  3: ['header1', 'header2', 'audio', 'chipset', 'io', 'argb']
};

/**
 * O controlador pede ~1 ms entre as transferências. O sleepSync(1) dorme ~16 ms no Windows (a resolução do relógio) e
 * seguraria junto as cores das memórias, que saem deste mesmo processo: aqui a espera é ativa, só desse 1 ms.
 */
function settle(ms = 1) { for (const end = performance.now() + ms; performance.now() < end;); }

const isAsrock = manufacturer => /asrock/i.test(String(manufacturer || ''));

/** LEDs controláveis: [{ role, select }], select = valor do registrador 0x31. */
function ledsFor(major, sizes) {
  if (major === 1) return [{ role: 'board', select: 0 }];
  // Na v1 a contagem só diz se a zona existe (a cor é uma por zona). A B450 Pro4 com firmware 2.11 responde
  // 101/0/0/0/0/0 tendo os conectores RGB, do cooler AMD e endereçável: com uma tabela assim, os três são oferecidos.
  if (major === 2 && sizes.slice(0, 5).some(n => n > MAX_ZONE_LEDS)) sizes = sizes.map((n, zone) => (HEADER_ZONES.includes(zone) ? n || 1 : n));
  const out = [];
  let next = 0;
  ZONES[major].forEach((role, zone) => {
    const count = sizes[zone];
    if (!count) return;
    if (major === 2) { out.push({ role, select: zone }); return; } // v1: uma cor por zona
    if (role === 'argb') { out.push({ role, select: ARGB_LED_V2 }); return; }
    for (let i = 0; i < count; i++) out.push({ role, select: next++, n: count > 1 ? i + 1 : 0 });
  });
  return out;
}

/** Leitura com novas tentativas: outro programa no barramento pode atrapalhar uma. Devolve a última resposta (ou null). */
function readBlock(bus, reg, valid) {
  let r = null;
  for (let i = 0; i < 3; i++) {
    if (i) settle(5);
    r = bus.readBlockData(ADDRESS, reg) || r;
    if (r && valid(r)) break;
  }
  return r && [...r];
}
// 255 em tudo é barramento sem resposta, não tabela; na v2 cada LED tem endereço próprio, então a contagem precisa valer
const sizesOk = major => s => s.length === 6 && !s.every(n => n === 0xFF) && (major === 2 || s.slice(0, 5).every(n => n <= MAX_ZONE_LEDS));

/**
 * Procura o controlador num barramento. Só leituras. Devolve null se não houver um conhecido.
 * board: { manufacturer, product } do SMBIOS.
 */
function detect(bus, board, log = () => {}) {
  if (!isAsrock(board?.manufacturer)) return null;
  const version = readBlock(bus, REG.VERSION, v => v.length === 2 && FAMILIES[v[0]]);
  if (!version) return null;
  if (version.length !== 2 || !FAMILIES[version[0]]) {
    log(`Placa ASRock: 0x6a respondeu com uma versão desconhecida [${version.join(', ')}]: nada foi alterado`);
    return null;
  }
  const [major, minor] = version;
  let sizes = null;
  if (major !== 1) {
    settle();
    sizes = readBlock(bus, REG.SIZES, sizesOk(major));
    if (!sizes || !sizesOk(major)(sizes)) {
      log(`Placa ASRock: ${FAMILIES[major]} ${major}.${minor} respondeu, mas a tabela de zonas ${sizes ? `não faz sentido [${sizes}]` : 'não pôde ser lida'}`);
      return null;
    }
  }
  const leds = ledsFor(major, sizes);
  if (!leds.length) { log(`Placa ASRock: ${FAMILIES[major]} ${major}.${minor} sem nenhuma zona ligada`); return null; }
  log(`Placa-mãe encontrada em 0x6a: ASRock ${board.product || ''} (${FAMILIES[major]} ${major}.${minor}, zonas ${sizes ? sizes.join('/') : '1'}; usadas: ${leds.map(l => l.role).join(', ')})`);
  return {
    kind: 'asrock', addr: ADDRESS, vendor: 'ASRock', name: `ASRock ${board.product || ''}`.trim(),
    firmware: `${major}.${minor}`, pid: null, leds: leds.length, zones: leds.map(({ role, n }) => ({ role, n: n || 0 })),
    family: major, selects: leds.map(l => l.select), bus, ready: false, prev: null
  };
}

const put = (dev, reg, bytes) => { dev.bus.writeBlockData(dev.addr, reg, bytes); settle(); };

/** Liga o modo de cor fixa (um modo para a placa toda; na v1, um por zona). */
function prepare(dev) {
  if (dev.family !== 2) { put(dev, REG.MODE, [STATIC]); return; }
  put(dev, REG.SET_ALL, [0]);
  for (const zone of dev.selects) { put(dev, REG.SELECT, [zone]); put(dev, REG.MODE, [STATIC]); }
}

/** rgb: [r,g,b,...] na ordem de dev.zones. Só as zonas que mudaram são escritas. */
function setColors(dev, rgb) {
  try {
    if (!dev.ready) { prepare(dev); dev.ready = true; dev.prev = null; }
    const colorReg = dev.family === 3 ? REG.COLOR_V2 : STATIC;
    dev.selects.forEach((select, i) => {
      const c = [0, 1, 2].map(k => rgb[i * 3 + k] | 0);
      if (dev.prev && c.every((v, k) => v === dev.prev[i * 3 + k])) return;
      put(dev, REG.SELECT, [select]);
      put(dev, colorReg, c);
    });
    dev.prev = Array.from({ length: dev.leds * 3 }, (_, i) => rgb[i] | 0);
  } catch (e) {
    dev.ready = false; dev.prev = null; // na próxima: modo de novo e todas as cores
    throw e;
  }
}

module.exports = { detect, setColors, isAsrock, ADDRESS };
