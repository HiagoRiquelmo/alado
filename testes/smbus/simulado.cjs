// PC simulado: driver PawnIO, trava e aparelhos no SMBus. O mesmo de src/bin/teste_auxiliar.rs.
const crc8 = b => { let c = 0; for (const x of b) { c ^= x; for (let i = 0; i < 8; i++) c = c & 128 ? ((c << 1) ^ 7) & 255 : (c << 1) & 255; } return c; };
const within = (list, k) => (list || []).some(([a, b]) => k >= a && k < b);
module.exports = spec => {
  const log = [], ports = spec.ports.map(p => p.map(c => ({ ...c, ptr: 0, regs: {}, at: c.addr }))); let n = 0, locks = 0;
  for (const c of ports.flat()) if (c.type === 'ene') { [...Buffer.from(c.version), 0].forEach((b, i) => { c.regs[0x1000 + i] = b; }); if (c.micron) [...Buffer.from('Micron'), 0].forEach((b, i) => { c.regs[0x1030 + i] = b; }); c.table.forEach((b, i) => { c.regs[0x1C00 + i] = b; }); }
  const put = (c, v) => { c.regs[c.ptr] = v; if (c.at === 0x77 && c.ptr === 0x80F9 && c.regs[0x80F8] === c.slot) c.at = v >> 1; c.ptr++; };
  const xfer = (kind, port, [addr, rw, cmd, proto, ...d]) => {
    const chips = ports[port].filter(c => c.at === addr); if (!chips.length || within(spec.nak, n)) return null;
    const raw = Buffer.alloc(40); d.forEach((v, i) => raw.writeBigInt64LE(v, i * 8)); const c = chips[0], block = [...raw.subarray(1, 1 + raw[0])];
    if (rw === 1 && proto === 5) { const r = c.type === 'asrock' ? (cmd === 0 ? c.version : cmd === 0x33 ? c.sizes : null) : null; if (!r) return null; const o = Buffer.alloc(40); o[0] = r.length; Buffer.from(r).copy(o, kind === 'I801' ? 8 : 1); return [0, 1, 2, 3, 4].map(i => o.readBigInt64LE(i * 8)); }
    let v = 0;
    if (c.type === 'corsair') { if (rw === 0 && cmd === 0x21) c.ptr = 0; if (rw === 1) v = cmd === 0x43 ? c.id43 : cmd === 0x44 ? c.id44 : cmd === 0x40 ? c.info[c.ptr++] || 0 : cmd === 0x42 ? crc8(c.info) ^ (c.badCrc ? 1 : 0) : 0; }
    if (c.type === 'plain') v = c.value;
    if (c.type === 'ene') {
      if (rw === 1) v = proto === 1 ? 0 : cmd >= 0xA0 && cmd < 0xB0 ? cmd - 0xA0 : cmd === 0x81 ? c.regs[c.ptr] || 0 : 0;
      else for (const x of chips) { if (proto === 3 && cmd === 0) x.ptr = (raw[0] << 8) | raw[1]; if (proto === 2 && cmd === 1) put(x, raw[0]); if (proto === 5 && cmd === 3) { if (x.noBlock) return null; block.forEach(b => put(x, b)); } }
    }
    return [BigInt(v), 0n, 0n, 0n, 0n];
  };
  class PawnIO {
    open() { log.push('abre'); if (spec.openError) { const e = spec.openError, key = e === 2 || e === 3 ? 'ram.driverMissing' : e === 5 ? 'ram.driverDenied' : 'ram.driverOpen'; throw Object.assign(new Error(`PawnIO open failed (Win32 error ${e})`), { code: e, i18n: { key, vars: { code: e } } }); } }
    load(b) { log.push('módulo ' + b.length); this.kind = b.length === spec.sizes[0] ? 'PIIX4' : 'I801'; if ((spec.refuse || []).includes(this.kind)) throw Object.assign(new Error('module refused by the driver (Win32 error 1)'), { i18n: { key: 'ram.moduleRefused', vars: { code: 1 } } }); }
    execute(name, input, out) {
      input = input.map(v => BigInt.asIntN(64, BigInt(v)));
      if (name === 'ioctl_piix4_port_sel') { this.port = Number(input[0]); log.push(`porta ${this.port} ${out}`); if (this.port === 1 && spec.noAux) throw new Error(name + ' falhou (erro 50)'); return [0n]; }
      const nums = input.map((v, i) => (i < 4 ? Number(v) : v)), r = xfer(this.kind, this.port || 0, nums); n++;
      log.push(`${this.port || 0} ${input.join(',')} ${out} = ${r ? r.join(',') : 'erro'}`);
      if (!r) throw Object.assign(new Error(name + ' falhou (erro 121)'), { code: 'EXEC' });
      return r;
    }
    close() {}
  }
  class SmbusMutex { lock(ms) { const ok = !within(spec.busy, locks++); log.push(`trava ${ms} ${ok}`); return ok; } unlock() { log.push('solta'); } }
  return { PawnIO, SmbusMutex, log };
};
