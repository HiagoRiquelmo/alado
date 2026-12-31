//! LEDs e conectores RGB de placas-mãe ASRock (Polychrome SYNC / ASR LED) pelo SMBus: B450 Pro4 e a maioria das AM4/LGA1151.
//! Fatos de hardware conferidos com o projeto OpenRGB. Controlador em 0x6A, sempre com transferências em bloco:
//!   0x00 → [maior, menor] versão. Maior: 1 = ASR LED · 2 = Polychrome v1 · 3 = v2
//!   0x33 → 6 contagens de LEDs: conector RGB 1, conector RGB 2, três zonas da placa, conector endereçável
//!   0x30 ← modo (0x11 = cor fixa) · 0x31 ← zona/LED escolhido · 0x32 ← 0 ("todas iguais" desligado, só na v1)
//!   cor: v1 e ASR LED escrevem em 0x11; v2 em 0x34
//! Segurança: só é procurado em placa da ASRock, a busca só faz leituras, e os registradores de configuração da placa
//! (0x33 tamanhos, 0x35 ordem de cor) nunca são escritos.
use super::{bus::Bus, ene::Io, Chip, Dimm, Log, Res};
use std::time::{Duration, Instant};

const ADDRESS: u8 = 0x6A;
const VERSION: u8 = 0x00;
const MODE: u8 = 0x30;
const SELECT: u8 = 0x31;
const SET_ALL: u8 = 0x32;
const SIZES: u8 = 0x33;
const COLOR_V2: u8 = 0x34;
const STATIC: u8 = 0x11; // modo "cor fixa" e, na v1 e no ASR LED, também o registrador da cor
const ARGB_LED_V2: u8 = 0x19; // na v2 o conector endereçável inteiro é este "LED"
const MAX_ZONE_LEDS: u8 = 30;
const HEADER_ZONES: [usize; 3] = [0, 1, 5];
fn family(major: u8) -> Option<&'static str> { match major { 1 => Some("ASR LED"), 2 => Some("Polychrome v1"), 3 => Some("Polychrome v2"), _ => None } }

/// O controlador pede ~1 ms entre as transferências. A pausa comum dormiria ~16 ms e seguraria junto as cores das memórias:
/// aqui a espera é ativa.
fn settle(ms: u64) { let (t, d) = (Instant::now(), Duration::from_millis(ms)); while t.elapsed() < d { std::hint::spin_loop(); } }
pub fn is_asrock(manufacturer: &str) -> bool { manufacturer.to_ascii_lowercase().contains("asrock") }

/// LEDs controláveis: (papel, número, valor do registrador 0x31).
fn leds_for(major: u8, sizes: &[u8]) -> Vec<(&'static str, u8, u8)> {
    if major == 1 { return vec![("board", 0, 0)]; }
    let mut sizes = sizes.to_vec();
    // Na v1 a contagem só diz se a zona existe. A B450 Pro4 com firmware 2.11 responde 101/0/0/0/0/0 tendo os três conectores.
    if major == 2 && sizes[..5].iter().any(|n| *n > MAX_ZONE_LEDS) { for z in HEADER_ZONES { sizes[z] = sizes[z].max(1); } }
    let roles = if major == 2 { ["header1", "header2", "chipset", "io", "audio", "argb"] } else { ["header1", "header2", "audio", "chipset", "io", "argb"] };
    let (mut out, mut next) = (vec![], 0u8);
    for (zone, role) in roles.into_iter().enumerate() {
        let count = sizes[zone];
        if count == 0 { continue; }
        if major == 2 { out.push((role, 0, zone as u8)); continue; } // uma cor por zona
        if role == "argb" { out.push((role, 0, ARGB_LED_V2)); continue; }
        for i in 0..count { out.push((role, if count > 1 { i + 1 } else { 0 }, next)); next += 1; }
    }
    out
}
/// Até três tentativas: outro programa no barramento pode atrapalhar uma. Devolve a última resposta.
fn read_block(bus: &Bus, reg: u8, valid: impl Fn(&[u8]) -> bool) -> Res<Option<Vec<u8>>> {
    let mut r = None;
    for i in 0..3 {
        if i > 0 { settle(5); }
        r = bus.read_block(ADDRESS, reg)?.or(r);
        if r.as_deref().is_some_and(&valid) { break; }
    }
    Ok(r)
}
/// 255 em tudo é barramento sem resposta; na v2 cada LED tem endereço próprio, então a contagem precisa valer.
fn sizes_ok(major: u8, s: &[u8]) -> bool { s.len() == 6 && s.iter().any(|n| *n != 0xFF) && (major == 2 || s[..5].iter().all(|n| *n <= MAX_ZONE_LEDS)) }
fn join(v: &[u8], sep: &str) -> String { v.iter().map(u8::to_string).collect::<Vec<_>>().join(sep) }

/// Procura o controlador num barramento. Só leituras.
pub fn detect(bus: &Bus, aux: bool, product: &str, log: Log) -> Res<Option<Dimm>> {
    let version_ok = |v: &[u8]| v.len() == 2 && family(v[0]).is_some();
    let Some(v) = read_block(bus, VERSION, version_ok)? else { return Ok(None) };
    if !version_ok(&v) { log(format!("Placa ASRock: 0x6a respondeu com uma versão desconhecida [{}]: nada foi alterado", join(&v, ", "))); return Ok(None); }
    let (major, what) = (v[0], format!("{} {}.{}", family(v[0]).unwrap(), v[0], v[1]));
    let mut sizes = None;
    if major != 1 {
        settle(1);
        sizes = read_block(bus, SIZES, |s| sizes_ok(major, s))?;
        if !sizes.as_deref().is_some_and(|s| sizes_ok(major, s)) {
            log(format!("Placa ASRock: {what} respondeu, mas a tabela de zonas {}", sizes.map_or("não pôde ser lida".into(), |s| format!("não faz sentido [{}]", join(&s, ",")))));
            return Ok(None);
        }
    }
    let leds = leds_for(major, sizes.as_deref().unwrap_or(&[]));
    if leds.is_empty() { log(format!("Placa ASRock: {what} sem nenhuma zona ligada")); return Ok(None); }
    log(format!("Placa-mãe encontrada em 0x6a: ASRock {product} ({what}, zonas {}; usadas: {})", sizes.map_or("1".into(), |s| join(&s, "/")), leds.iter().map(|l| l.0).collect::<Vec<_>>().join(", ")));
    Ok(Some(Dimm { addr: ADDRESS, name: format!("ASRock {product}").trim().into(), leds: leds.len(), firmware: format!("{}.{}", v[0], v[1]), pid: None, vendor: "ASRock",
        chip: Chip::Asrock { family: major, zones: leds.iter().map(|l| (l.0, l.1)).collect(), selects: leds.iter().map(|l| l.2).collect(), aux, prev: None } }))
}

fn put(bus: &Bus, reg: u8, bytes: &[u8]) -> Res<()> { bus.write_block_data(ADDRESS, reg, bytes)?; settle(1); Ok(()) }
/// Modo de cor fixa: um para a placa toda; na v1, um por zona.
fn prepare(bus: &Bus, family: u8, selects: &[u8]) -> Res<()> {
    if family != 2 { return put(bus, MODE, &[STATIC]); }
    put(bus, SET_ALL, &[0])?;
    for z in selects { put(bus, SELECT, &[*z])?; put(bus, MODE, &[STATIC])?; }
    Ok(())
}
/// Cores na ordem das zonas; só as que mudaram são escritas. `prev` None = ligar o modo de novo e mandar todas.
pub fn set_colors(bus: &Bus, family: u8, selects: &[u8], prev: &mut Option<Vec<u8>>, rgb: &[u8]) -> Res<()> {
    let old = prev.take(); // numa falha fica None: na próxima, modo de novo e todas as cores
    if old.is_none() { prepare(bus, family, selects)?; }
    let new: Vec<u8> = (0..selects.len() * 3).map(|i| rgb.get(i).copied().unwrap_or(0)).collect();
    for (i, select) in selects.iter().enumerate() {
        let c = &new[i * 3..i * 3 + 3];
        if old.as_ref().is_some_and(|o| o[i * 3..i * 3 + 3] == *c) { continue; }
        put(bus, SELECT, &[*select])?;
        put(bus, if family == 3 { COLOR_V2 } else { STATIC }, c)?;
    }
    *prev = Some(new);
    Ok(())
}
