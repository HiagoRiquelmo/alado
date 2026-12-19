'use strict';
// Barramento SMBus através de um módulo PawnIO oficial (AMD PIIX4/FCH ou Intel I801).
// Função do módulo: ioctl_smbus_xfer(in[0]=endereço, in[1]=0 escrita|1 leitura, in[2]=comando, in[3]=protocolo, in[4..8]=dados)
const fs = require('fs');
const path = require('path');
const { PawnIO, SmbusMutex } = require('./pawnio');

// Protocolos SMBus (mesma numeração do i2c-dev do Linux, que é a do módulo). Corsair usa BYTE_DATA e BLOCK_DATA;
// o ENE (memórias "Aura Sync" de várias marcas) usa também BYTE (receber byte) e WORD_DATA (ponteiro de 16 bits).
const PROTO = { BYTE: 1, BYTE_DATA: 2, WORD_DATA: 3, BLOCK_DATA: 5 };
const WRITE = 0, READ = 1;

class SmbusBus {
  constructor() { this.dev = null; this.kind = null; this.mutex = new SmbusMutex(); }

  /**
   * Abre o driver e carrega o primeiro módulo compatível com o chipset.
   * port (só AMD): 0 = barramento principal, onde ficam as memórias; 1 = auxiliar (0x0B20), onde várias placas-mãe
   * põem o controlador de iluminação. Cada SmbusBus carrega a própria cópia do módulo e fica numa porta só.
   */
  open(modulesDir, port = 0) {
    const candidates = [['PIIX4', 'SmbusPIIX4.bin'], ['I801', 'SmbusI801.bin']];
    const errors = [];
    for (const [kind, file] of candidates) {
      const p = path.join(modulesDir, file);
      if (!fs.existsSync(p)) { errors.push(`${file} missing`); continue; }
      const dev = new PawnIO();
      try {
        dev.open();
        dev.load(fs.readFileSync(p));
        this.dev = dev;
        this.kind = kind;
        this.selectPort(port);
        return kind;
      } catch (e) {
        dev.close();
        if ([2, 3, 5].includes(e.code)) throw e; // driver ausente ou sem permissão: não adianta tentar o próximo módulo
        errors.push(`${kind}: ${e.message}`);
      }
    }
    const details = errors.join('; ');
    throw Object.assign(new Error('no compatible SMBus controller: ' + details), { i18n: { key: 'ram.noSmbus', vars: { details } } });
  }

  selectPort(port) {
    if (this.kind !== 'PIIX4') return;
    this.locked(() => this.dev.execute('ioctl_piix4_port_sel', [port], 1));
  }

  locked(fn) {
    if (!this.mutex.lock(500)) throw Object.assign(new Error('SMBus busy (another program holds the bus)'), { i18n: { key: 'ram.busBusy' } });
    try { return fn(); } finally { this.mutex.unlock(); }
  }

  xfer(addr, rw, cmd, proto, data = []) {
    const input = [addr, rw, cmd, proto, ...data];
    while (input.length < 9) input.push(0);
    return this.dev.execute('ioctl_smbus_xfer', input, 5);
  }

  /** -1 = ninguém respondeu nesse endereço. Barramento ocupado por outro programa é erro (sobe): não é "sem memória". */
  readByteData(addr, reg) {
    return this.locked(() => { try { return Number(this.xfer(addr, READ, reg, PROTO.BYTE_DATA)[0] & 0xFFn); } catch { return -1; } });
  }

  /** SMBus receive byte (sem registrador). -1 = ninguém respondeu. É assim que o chip ENE é procurado. */
  readByte(addr) {
    return this.locked(() => { try { return Number(this.xfer(addr, READ, 0, PROTO.BYTE)[0] & 0xFFn); } catch { return -1; } });
  }

  writeWordData(addr, reg, word) {
    this.locked(() => this.xfer(addr, WRITE, reg, PROTO.WORD_DATA, [word & 0xFFFF]));
  }

  writeByteData(addr, reg, value) {
    this.locked(() => this.xfer(addr, WRITE, reg, PROTO.BYTE_DATA, [value & 0xFF]));
  }

  /**
   * Leitura em bloco SMBus: os bytes (1..32) ou null se ninguém respondeu. O tamanho vem no 1º byte; os dados vêm
   * logo depois dele no módulo da AMD (PIIX4) e a partir da 2ª célula de 64 bits no da Intel (I801).
   */
  readBlockData(addr, reg) {
    return this.locked(() => {
      let cells;
      try { cells = this.xfer(addr, READ, reg, PROTO.BLOCK_DATA); } catch { return null; }
      const raw = Buffer.alloc(40);
      cells.slice(0, 5).forEach((c, i) => raw.writeBigInt64LE(c, i * 8));
      const len = raw[0], start = this.kind === 'I801' ? 8 : 1;
      return len >= 1 && len <= 32 ? [...raw.subarray(start, start + len)] : null;
    });
  }

  close() { this.dev?.close(); this.dev = null; }

  /** Escrita em bloco SMBus (1..32 bytes). Os bytes são empacotados em células de 64 bits: [tamanho, dados...] */
  writeBlockData(addr, reg, bytes) {
    if (bytes.length < 1 || bytes.length > 32) throw new Error('Bloco SMBus deve ter 1 a 32 bytes');
    const packed = Buffer.alloc(40);
    packed[0] = bytes.length;
    for (let i = 0; i < bytes.length; i++) packed[1 + i] = bytes[i] & 0xFF;
    const cells = [];
    for (let i = 0; i < 5; i++) cells.push(packed.readBigUInt64LE(i * 8));
    this.locked(() => this.xfer(addr, WRITE, reg, PROTO.BLOCK_DATA, cells));
  }
}

module.exports = { SmbusBus };
