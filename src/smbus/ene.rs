//! Controlador de LED ENE (o chip do "ASUS Aura"): memórias RGB "compatíveis com Aura Sync" de muitas marcas e Radeon ASUS.
//! Mapa de registradores e sequências levantados pelo projeto OpenRGB (GPL-2.0-or-later).
//!
//! Registradores de 16 bits acessados por um "ponteiro":
//!   ponteiro  escrita word no comando 0x00, com os bytes do registrador trocados
//!   leitura   byte-data no comando 0x81 · escrita: byte-data no 0x01, bloco no 0x03 (até 3 bytes)
//!
//! Memórias: ao ligar o PC, TODOS os pentes respondem em 0x77. Cada um ganha um endereço livre da lista (pelo slot), como o
//! OpenRGB faz. A troca vale até o PC desligar e é o único comando escrito na detecção.
//! Segurança: nunca toca 0x50–0x57 (SPD) nem 0x36/0x37 (página do SPD da DDR4); nada é gravado na flash do chip.
use super::{bus::Bus, Chip, Dimm, Log, Res};
use crate::engine::plugin::io::sleep;

/// Barramento visto pelo chip. None na leitura = ninguém respondeu.
pub trait Io {
    fn lock(&self) -> Res<()> { Ok(()) }
    fn unlock(&self) {}
    fn read_byte(&self, addr: u8) -> Res<Option<u8>>;
    fn read_byte_data(&self, addr: u8, cmd: u8) -> Res<Option<u8>>;
    fn write_word_data(&self, addr: u8, cmd: u8, word: u16) -> Res<()>;
    fn write_byte_data(&self, addr: u8, cmd: u8, v: u8) -> Res<()>;
    /// Pode falhar: aí as cores vão byte a byte.
    fn write_block_data(&self, addr: u8, cmd: u8, bytes: &[u8]) -> Res<()>;
}

pub mod reg {
    pub const DEVICE_NAME: u16 = 0x1000; // texto da versão, 16 bytes
    pub const MICRON_CHECK: u16 = 0x1030; // "Micron" aqui = memória Crucial com outro firmware: não é para mexer
    pub const CONFIG_TABLE: u16 = 0x1C00; // quantidade de LEDs e canais
    pub const COLORS_DIRECT: u16 = 0x8000;
    pub const DIRECT: u16 = 0x8020; // 1 = cores vindas do app
    pub const APPLY: u16 = 0x80A0; // 0x01 = aplicar (0xAA = gravar na flash: NUNCA usado)
    pub const SLOT_INDEX: u16 = 0x80F8; // memórias: seleciona o pente pelo slot…
    pub const I2C_ADDRESS: u16 = 0x80F9; // …e troca o endereço dele
    pub const COLORS_DIRECT_V2: u16 = 0x8100;
}
const MAX_BLOCK: usize = 3;
const MAX_LEDS: u8 = 30;
const DRAM_CHANNELS: [u8; 3] = [0x05, 0x0E, 0x8A];

/// Onde ficam as cores, os canais e a contagem de LEDs em cada versão do firmware.
#[derive(Clone, Copy, PartialEq, Debug)]
pub struct Layout { pub direct: u16, pub channel: usize, pub count: usize, pub known: bool }
const fn layout(direct: u16, channel: usize, count: usize) -> Layout { Layout { direct, channel, count, known: true } }
const V1: Layout = layout(reg::COLORS_DIRECT, 0x13, 0x02);
const V2: Layout = layout(reg::COLORS_DIRECT_V2, 0x1B, 0x02);
const V2_OLD: Layout = layout(reg::COLORS_DIRECT_V2, 0x13, 0x02);
const V2_ALT: Layout = layout(reg::COLORS_DIRECT_V2, 0x1B, 0x03);
pub const VERSIONS: [(&str, Layout); 15] = [
    ("LED-0116", V1), ("DIMM_LED-0102", V1), ("DIMM_LED-0103", V1), ("AUDA0-E6K5-0101", V2_OLD),
    ("AUMA0-E6K5-0104", V2), ("AUMA0-E6K5-0105", V2), ("AUMA0-E6K5-0106", V2), ("AUMA0-E8K4-0101", V1),
    ("AUMA0-E6K5-0107", V2_ALT), ("AUMA0-E6K5-1107", V2_ALT), ("AUMA0-E6K5-1110", V2_ALT), ("AUMA0-E6K5-1111", V2_ALT),
    ("AUMA0-E6K5-1113", V2_ALT), ("AUMA0-E6K5-1114", V2_ALT), ("AUMA0-E6K5-0008", layout(reg::COLORS_DIRECT_V2, 0x13, 0x03)),
];
/// Versão fora da tabela: deduz pela família do texto.
pub fn layout_for(version: &str) -> Option<Layout> {
    if let Some(v) = VERSIONS.iter().find(|v| v.0 == version) { return Some(v.1); }
    [("DIMM_LED-", V1), ("AUDA0-", V2_OLD), ("AUMA0-E6K5-", V2_ALT)].iter().find(|f| version.starts_with(f.0)).map(|f| Layout { known: false, ..f.1 })
}

/// Ponteiro + dado sem outro programa no meio.
fn atomic<T>(io: &dyn Io, f: impl FnOnce() -> Res<T>) -> Res<T> { io.lock()?; let r = f(); io.unlock(); r }
fn read_reg(io: &dyn Io, addr: u8, reg: u16) -> Res<Option<u8>> { atomic(io, || { io.write_word_data(addr, 0x00, reg.swap_bytes())?; io.read_byte_data(addr, 0x81) }) }
fn write_reg(io: &dyn Io, addr: u8, reg: u16, v: u8) -> Res<()> { atomic(io, || { io.write_word_data(addr, 0x00, reg.swap_bytes())?; io.write_byte_data(addr, 0x01, v) }) }
fn write_reg_block(io: &dyn Io, addr: u8, reg: u16, bytes: &[u8]) -> Res<()> {
    atomic(io, || {
        io.write_word_data(addr, 0x00, reg.swap_bytes())?;
        if io.write_block_data(addr, 0x03, bytes).is_err() { for b in bytes { io.write_byte_data(addr, 0x01, *b)?; } } // o chip avança o ponteiro sozinho
        Ok(())
    })
}
fn read_string(io: &dyn Io, addr: u8, reg: u16) -> Res<Option<String>> {
    let mut b = vec![];
    for i in 0..16 { let Some(v) = read_reg(io, addr, reg + i)? else { return Ok(None) }; b.push(v); }
    b[15] = 0;
    Ok(Some(b.into_iter().take_while(|v| *v != 0).map(char::from).collect()))
}
/// Assinatura do ENE, só leituras: os registradores SMBus 0xA0..0xAF devolvem 0..15.
fn looks_ene(io: &dyn Io, addr: u8) -> Res<bool> { for i in 0..16 { if io.read_byte_data(addr, 0xA0 + i)? != Some(i) { return Ok(false); } } Ok(true) }

/// `leds` = 0: firmware desconhecido ou tabela sem sentido.
#[derive(Debug, PartialEq)]
pub struct Info { pub version: String, pub leds: usize, pub direct_reg: u16, pub dram: bool, pub known: bool }
/// Tem um chip ENE neste endereço? Só leituras (o ponteiro é um registrador de trabalho do próprio chip).
pub fn probe(io: &dyn Io, addr: u8) -> Res<Option<Info>> {
    if io.read_byte(addr)?.is_none() && io.read_byte_data(addr, 0x00)?.is_none() { return Ok(None); }
    if !looks_ene(io, addr)? || read_string(io, addr, reg::MICRON_CHECK)?.as_deref() == Some("Micron") { return Ok(None); }
    let Some(version) = read_string(io, addr, reg::DEVICE_NAME)? else { return Ok(None) };
    let Some(l) = layout_for(&version) else { return Ok(Some(Info { version, leds: 0, direct_reg: 0, dram: false, known: false })) };
    let mut table = [0u8; 0x23];
    for (i, t) in table.iter_mut().enumerate() { let Some(v) = read_reg(io, addr, reg::CONFIG_TABLE + i as u16)? else { return Ok(None) }; *t = v; }
    let leds = table[l.count];
    Ok(Some(Info { version, leds: if leds <= MAX_LEDS { leds.into() } else { 0 }, direct_reg: l.direct, dram: table[l.channel..l.channel + 8].iter().any(|c| DRAM_CHANNELS.contains(c)), known: l.known }))
}
/// Modo direto (cores do app). Volátil: some quando o PC desliga.
pub fn set_direct(io: &dyn Io, addr: u8, on: bool) -> Res<()> { write_reg(io, addr, reg::DIRECT, on.into())?; write_reg(io, addr, reg::APPLY, 0x01) }
/// Cores na ordem do chip (R, B, G), em blocos de 3 bytes; com `prev`, só os que mudaram. Devolve o próximo `prev`.
pub fn write_colors(io: &dyn Io, addr: u8, direct_reg: u16, rgb: &[u8], leds: usize, prev: Option<&[u8]>) -> Res<Vec<u8>> {
    let at = |i: usize| rgb.get(i).copied().unwrap_or(0);
    let bytes: Vec<u8> = (0..leds).flat_map(|i| [at(i * 3), at(i * 3 + 2), at(i * 3 + 1)]).collect();
    let prev = prev.filter(|p| p.len() == bytes.len());
    for (i, chunk) in bytes.chunks(MAX_BLOCK).enumerate() {
        let off = i * MAX_BLOCK;
        if prev.is_some_and(|p| p[off..off + chunk.len()] == *chunk) { continue; }
        write_reg_block(io, addr, direct_reg + off as u16, chunk)?;
    }
    Ok(bytes)
}

// ---- memórias
const DEFAULT_ADDR: u8 = 0x77;
const ADDRESSES: [u8; 16] = [0x70, 0x71, 0x72, 0x73, 0x74, 0x75, 0x76, 0x77, 0x4F, 0x66, 0x67, 0x39, 0x3A, 0x3B, 0x3C, 0x3D];
const SHARED_WITH_BOARD: u8 = 0x4F; // em placas ASUS antigas o Aura da própria placa fica aqui: só vale se for memória

/// Mesmo algoritmo do OpenRGB, com uma trava a mais: só escreve em 0x77 se lá responder um chip ENE de verdade.
fn remap(bus: &Bus, log: Log) -> Res<()> {
    let mut free = ADDRESSES.iter();
    for slot in 0..8 {
        if bus.read_byte(DEFAULT_ADDR)?.is_none() { break; } // ninguém mais em 0x77
        if !looks_ene(bus, DEFAULT_ADDR)? { log("Memória ENE: o que responde em 0x77 não é um chip ENE; nada foi alterado".into()); break; }
        let mut next = None;
        for a in free.by_ref() { if bus.read_byte(*a)?.is_none() { next = Some(*a); break; } }
        let Some(a) = next else { log("Memória ENE: sem endereço livre para trocar".into()); break };
        log(format!("Memória ENE: slot {slot} → 0x{a:x}"));
        if let Err(e) = write_reg(bus, DEFAULT_ADDR, reg::SLOT_INDEX, slot).and_then(|()| write_reg(bus, DEFAULT_ADDR, reg::I2C_ADDRESS, a << 1)) { log(format!("Memória ENE: troca de endereço falhou: {}", e.msg)); break; }
        sleep(2.0);
    }
    Ok(())
}
/// Procura pentes ENE. `exclude`: endereços já tomados por outro controlador (ex.: Corsair).
pub fn detect(bus: &Bus, log: Log, exclude: &[u8]) -> Vec<Dimm> {
    let mut found = vec![];
    if let Err(e) = remap(bus, log) { log(format!("Memória ENE: {}", e.msg)); }
    for addr in ADDRESSES {
        if exclude.contains(&addr) { continue; }
        let info = probe(bus, addr).unwrap_or_else(|e| { log(format!("Memória ENE 0x{addr:x}: {}", e.msg)); None });
        sleep(1.0);
        let Some(i) = info else { continue };
        if i.leds == 0 { log(format!("Chip ENE em 0x{addr:x} com firmware \"{}\" sem LEDs conhecidos: ignorado", i.version)); continue; }
        if addr == SHARED_WITH_BOARD && !i.dram { log(format!("Chip ENE em 0x{addr:x} (\"{}\") não é de memória (placa-mãe?): ignorado", i.version)); continue; }
        log(format!("Memória encontrada em 0x{addr:x}: ENE \"{}\"{} ({} LEDs)", i.version, if i.known { "" } else { " (versão nova, deduzida)" }, i.leds));
        found.push(Dimm { addr, name: "Memória RGB (Aura Sync)".into(), leds: i.leds, firmware: i.version, pid: None, vendor: "ENE", chip: Chip::Ene { direct_reg: i.direct_reg, direct: false, prev: None } });
    }
    found
}
/// Cores no pente. A 1ª vez (e depois de uma falha) liga o modo direto e manda todas.
pub fn set_colors(io: &dyn Io, addr: u8, leds: usize, direct_reg: u16, direct: &mut bool, prev: &mut Option<Vec<u8>>, rgb: &[u8]) -> Res<()> {
    let r = (|| {
        if !*direct { set_direct(io, addr, true)?; *direct = true; *prev = None; }
        write_colors(io, addr, direct_reg, rgb, leds, prev.as_deref())
    })();
    match r { Ok(p) => { *prev = Some(p); Ok(()) } Err(e) => { *direct = false; *prev = None; Err(e) } }
}
