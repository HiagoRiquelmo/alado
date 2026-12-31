//! Memórias Corsair RGB (Vengeance / Dominator, DDR4 e DDR5). O controlador de LED do pente responde em 0x18–0x1F
//! (DDR5) ou 0x58–0x5F (DDR4).
//!   0x43/0x44  identificação · 0x61,0x21 inicia a leitura das informações; 0x40 lê (32 bytes); 0x42 CRC-8
//!   0x31/0x32  cores diretas: [qtd_leds, R,G,B…, CRC-8] em blocos de até 32 bytes
//! Segurança: NUNCA acessa 0x50–0x57 (chip SPD da memória) nem escreve fora dos registradores de cor/informação.
use super::{bus::Bus, ene::Io, Chip, Dimm, Log, Res};
use crate::engine::plugin::io::sleep;

const ADDRESSES: [u8; 16] = [0x18, 0x19, 0x1A, 0x1B, 0x1C, 0x1D, 0x1E, 0x1F, 0x58, 0x59, 0x5A, 0x5B, 0x5C, 0x5D, 0x5E, 0x5F];
struct Model { name: &'static str, pids: &'static [u16], leds: usize, reverse: bool }
const fn m(name: &'static str, pids: &'static [u16], leds: usize, reverse: bool) -> Model { Model { name, pids, leds, reverse } }
const MODELS: [Model; 9] = [
    m("Corsair Vengeance RGB Pro DDR4", &[0x0100, 0x0101], 10, false),
    m("Corsair Dominator Platinum RGB DDR4", &[0x0200, 0x0201], 12, true),
    m("Corsair Vengeance RGB Pro SL DDR4", &[0x0300, 0x0301], 10, false),
    m("Corsair Vengeance RGB RS DDR4", &[0x0400, 0x0401], 6, false),
    m("Corsair Dominator Platinum RGB DDR5", &[0x0600, 0x0601], 12, true),
    m("Corsair Dominator Titanium RGB DDR5", &[0x0800, 0x0801, 0x0810, 0x0811], 12, true),
    m("Corsair Vengeance RGB DDR5", &[0x0700, 0x0701, 0x0900, 0x0901, 0x0910, 0x0911], 10, false),
    m("Corsair Vengeance Shugo Series DDR5", &[0x0A00, 0x0A01, 0x0A10, 0x0A11], 10, false),
    m("Corsair Vengeance RGB RS DDR5", &[0x0B00, 0x0B01], 6, false),
];

/// CRC-8 (polinômio 0x07, valor inicial 0)
pub fn crc8(bytes: &[u8]) -> u8 { bytes.iter().fold(0, |c, b| (0..8).fold(c ^ b, |c, _| if c & 0x80 != 0 { (c << 1) ^ 0x07 } else { c << 1 })) }

struct Info { pid: u16, firmware: String, protocol: u8 }
fn read_info(bus: &Bus, addr: u8) -> Res<Option<Info>> {
    bus.write_byte_data(addr, 0x61, 0x00)?;
    bus.write_byte_data(addr, 0x21, 0x00)?;
    let mut d = [0u8; 32];
    for x in &mut d { let Some(v) = bus.read_byte_data(addr, 0x40)? else { return Ok(None) }; *x = v; }
    if bus.read_byte_data(addr, 0x42)? != Some(crc8(&d)) { return Ok(None); }
    Ok(Some(Info { pid: u16::from_le_bytes([d[2], d[3]]), firmware: format!("{}.{}.{}.{}", d[8], d[9], d[10], d[11]), protocol: d[28] }))
}

/// Procura pentes Corsair RGB: só leituras de identificação nos endereços de controlador de LED.
pub fn detect(bus: &Bus, log: Log) -> Res<Vec<Dimm>> {
    let mut found = vec![];
    for addr in ADDRESSES {
        if matches!(bus.read_byte_data(addr, 0x43)?, Some(0x1A..=0x1C)) && matches!(bus.read_byte_data(addr, 0x44)?, Some(0x01 | 0x03 | 0x04)) {
            let info = read_info(bus, addr).unwrap_or(None);
            let model = info.as_ref().and_then(|i| MODELS.iter().find(|m| m.pids.contains(&i.pid)));
            let name = model.map_or(if addr < 0x58 { "Corsair RGB DDR5" } else { "Corsair RGB DDR4" }, |m| m.name);
            let leds = model.map_or(10, |m| m.leds);
            log(format!("Memória encontrada em 0x{addr:x}: {name} ({leds} LEDs{})", info.as_ref().map_or(String::new(), |i| format!(", fw {}, protocolo {}", i.firmware, i.protocol))));
            found.push(Dimm { addr, name: name.into(), leds, pid: info.as_ref().map(|i| i.pid), firmware: info.map(|i| i.firmware).unwrap_or_default(), vendor: "Corsair", chip: Chip::Corsair { reverse: model.is_some_and(|m| m.reverse) } });
        }
        sleep(10.0);
    }
    Ok(found)
}

/// Cores [r,g,b,…] na ordem física dos LEDs (de baixo para cima).
pub fn set_colors(bus: &Bus, addr: u8, leds: usize, reverse: bool, rgb: &[u8]) -> Res<()> {
    let mut packet = vec![leds as u8];
    for i in 0..leds { let s = if reverse { leds - 1 - i } else { i } * 3; packet.extend((s..s + 3).map(|k| rgb.get(k).copied().unwrap_or(0))); }
    packet.push(crc8(&packet));
    bus.write_block_data(addr, 0x31, &packet[..packet.len().min(32)])?;
    if packet.len() > 32 { bus.write_block_data(addr, 0x32, &packet[32..])?; }
    Ok(())
}
