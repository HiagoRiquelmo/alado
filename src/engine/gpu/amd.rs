//! Controladores de LED das placas AMD de parceiros, pelo I2C da ADL. A sonda confirma QUE chip está no endereço antes de
//! qualquer escrita. Nada aqui grava na memória permanente da placa (os "Save" desses chips gastam a flash e não são usados).
//! Registradores e sequências: mapeados pelo projeto OpenRGB (GPL-2.0-or-later) para esses mesmos controladores.
use super::adl::Bus;
use crate::smbus::ene::{self, reg};
use serde_json::Value;
use std::{sync::{Arc, Condvar, Mutex, MutexGuard}, time::{Duration, Instant}};

pub type Color = [u8; 3];
#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Family {
    SapphireV1, // Nitro+ (RX 400/500/Vega): modo "custom" e brilho máximo (nesse chip 0 é o mais forte)
    SapphireV3, // Nitro+/Toxic/Pure (RX 5000 a 9000): controle externo desligado, modo "custom"
    RedDevilV1, // PowerColor (RX 5700/6000): 12 LEDs; 32 ms entre comandos
    RedDevilV2, // PowerColor (RX 7900/9070): 24 LEDs; sincronia com a placa-mãe desligada; 50 ms
    AsusAura,   // ROG Strix antigas: cor fixa e cores diretas
    Msi,        // Gaming X/Z: 3 zonas, modo fixo 0x13, brilho máximo (5 × 20)
    Ene,        // ASUS TUF / ROG STRIX (RX 6000 a 9000): o chip das memórias "Aura Sync"; LEDs lidos dele
    Gigabyte,   // AORUS/Gaming, RGB Fusion 2: comandos de 8 bytes sem registrador; 5 zonas
}
#[derive(Clone)]
pub struct Card { pub name: String, pub family: Family, family_name: String, pub addr: u8, pub leds: usize, direct_reg: u16, pub firmware: String }

/// Placas da lista com estes números PCI (pode haver mais de uma: a sonda decide).
pub fn candidates(dev: u16, sub_vendor: u16, sub_device: u16) -> Vec<Card> {
    let all: Value = serde_json::from_str(include_str!("amdCards.json")).expect("amdCards.json");
    let hex = |v: &Value| u16::from_str_radix(v.as_str().unwrap_or("").trim_start_matches("0x"), 16).unwrap_or(0);
    all["cards"].as_array().into_iter().flatten().filter(|c| (hex(&c["dev"]), hex(&c["subVendor"]), hex(&c["subDevice"])) == (dev, sub_vendor, sub_device)).filter_map(|c| {
        let name = c["family"].as_str()?;
        let (family, leds) = match name {
            "sapphireV1" => (Family::SapphireV1, 1), "sapphireV3" => (Family::SapphireV3, 1), "redDevilV1" => (Family::RedDevilV1, 12), "redDevilV2" => (Family::RedDevilV2, 24),
            "asusAura" => (Family::AsusAura, 1), "msi" => (Family::Msi, 3), "ene" => (Family::Ene, 0), "gigabyteFusion2" => (Family::Gigabyte, 5), _ => return None,
        };
        Some(Card { name: c["name"].as_str()?.into(), family, family_name: name.into(), addr: hex(&c["addr"]) as u8, leds, direct_reg: 0, firmware: String::new() })
    }).collect()
}

/// Uma escrita (o registrador, quando há, é o primeiro byte) e a pausa em ms que o chip precisa depois dela.
type Op = (Vec<u8>, f64);
fn op(b: &[u8]) -> Op { (b.to_vec(), 0.0) }
fn pointer(r: u16) -> Op { let [hi, lo] = r.to_be_bytes(); op(&[0x00, hi, lo]) }
fn uniform(c: &[Color]) -> bool { c.iter().all(|x| *x == c[0]) }
fn ene_bytes(c: &[Color]) -> Vec<u8> { c.iter().flat_map(|c| [c[0], c[2], c[1]]).collect() }

impl Card {
    pub fn label(&self) -> String { format!("{} ({}, I2C 0x{:x}, {} LED(s){})", self.name, self.family_name, self.addr, self.leds, if self.firmware.is_empty() { String::new() } else { format!(", {}", self.firmware) }) }
    /// Assinatura ou resposta do chip. No ENE, preenche o que só ele sabe (LEDs, registrador das cores, versão).
    pub fn verify(&mut self, bus: &Bus) -> bool {
        let a = self.addr;
        match self.family {
            Family::SapphireV1 => bus.read_reg(a, 0x00).is_some(),
            Family::SapphireV3 => bus.read_reg(a, 0x10).is_some(),
            Family::Msi => bus.read_reg(a, 0x22).is_some(),
            Family::RedDevilV1 => bus.read_block(a, 0x90, 3).is_some_and(|b| b == [1, 5, 0]),
            Family::RedDevilV2 => bus.read_block(a, 0x82, 3).is_some_and(|b| b == [1, 5, 0] || b == [1, 0x32, 0]),
            Family::AsusAura => bus.read_reg(a, 0x20) == Some(0x15) && bus.read_reg(a, 0x21) == Some(0x89),
            Family::Ene => match ene::probe(bus, a) { Ok(Some(i)) if i.leds > 0 => { (self.leds, self.direct_reg, self.firmware) = (i.leds, i.direct_reg, i.version); true } _ => false },
            Family::Gigabyte => bus.write(a, &[0xAB, 0, 0, 0, 0, 0, 0, 0]) && bus.read_block(a, 0, 4).is_some_and(|r| r[0] == 0xAB && r[1..] != [0xAB; 3]), // eco puro = não é o chip
        }
    }
    /// Põe o chip em cor fixa controlada pelo app.
    fn init(&self) -> Vec<Op> {
        match self.family {
            Family::SapphireV1 => vec![op(&[0x00, 0x04]), op(&[0x01, 0x00])],
            Family::SapphireV3 => vec![op(&[0x0F, 0x00]), op(&[0x10, 0x06])],
            Family::RedDevilV1 => vec![(vec![0x12, 0, 0, 0], 32.0), (vec![0x01, 0x01, 0xFF, 0x32], 32.0)],
            Family::RedDevilV2 => vec![(vec![0x04, 0, 0, 0], 50.0), (vec![0x01, 0x01, 0xFF, 0x32], 50.0)],
            Family::AsusAura => vec![op(&[0x07, 0x01])],
            Family::Msi => vec![op(&[0x36, 100]), op(&[0x22, 0x13])],
            Family::Ene => vec![pointer(reg::DIRECT), op(&[0x01, 0x01]), pointer(reg::APPLY), op(&[0x01, 0x01])], // volátil; nada vai para a flash
            Family::Gigabyte => vec![],
        }
    }
    /// Mostra as cores `c`; `p` = as últimas enviadas (onde dá, vai só o que mudou).
    fn frame(&self, c: &[Color], p: Option<&[Color]>) -> Vec<Op> {
        let regs = |r: [u8; 3], c: Color| [0, 1, 2].map(|k| op(&[r[k], c[k]]));
        let devil = |first: u8, whole: &[u8], ms: f64| if uniform(c) {
            if p.is_some_and(|p| uniform(p) && p[0] == c[0]) { return vec![]; }
            whole.iter().map(|r| (vec![*r, c[0][0], c[0][1], c[0][2]], ms)).collect()
        } else {
            c.iter().enumerate().filter(|(i, x)| p.is_none_or(|p| p[*i] != **x)).map(|(i, x)| (vec![first + i as u8, x[0], x[1], x[2]], ms)).collect::<Vec<Op>>()
        };
        match self.family {
            Family::SapphireV1 => regs([0x03, 0x04, 0x05], c[0]).into(),
            Family::SapphireV3 => regs([0x1A, 0x1B, 0x1C], c[0]).into(),
            Family::AsusAura => regs([0x04, 0x05, 0x06], c[0]).into(),
            Family::RedDevilV1 => devil(0x02, &[0x0E], 32.0),
            Family::RedDevilV2 => devil(0x10, &[0x30, 0x31], 50.0),
            Family::Msi => std::iter::once(op(&[0x26, 0x00])).chain([[0x30, 0x31, 0x32], [0x27, 0x28, 0x29], [0x2A, 0x2B, 0x2C]].into_iter().zip(c).flat_map(|(r, c)| regs(r, *c))).collect(),
            Family::Ene => {
                let (bytes, prev) = (ene_bytes(c), p.map(ene_bytes));
                bytes.chunks(3).enumerate().filter(|(i, b)| prev.as_ref().is_none_or(|p| p[i * 3..i * 3 + 3] != **b)).flat_map(|(i, b)| [pointer(self.direct_reg + i as u16 * 3), op(&[0x03, 3, b[0], b[1], b[2]])]).collect()
            }
            // o pacote de modo (fixo, brilho máx.) vai ANTES de cada cor, em toda atualização: só na 1ª vez, o chip parava de mudar
            Family::Gigabyte => (0..5).filter(|z| p.is_none_or(|p| p[*z] != c[*z])).flat_map(|z| {
                let color = match z { 0 | 1 => [0xB0, 0x01, c[0][0], c[0][1], c[0][2], c[1][0], c[1][1], c[1][2]], 2 => [0xB1, 0x01, c[2][0], c[2][1], c[2][2], 0, 0, 0], _ => [0x40, c[z][0], c[z][1], c[z][2], z as u8 + 1, 0, 0, 0] };
                [op(&[0x88, 0x01, 0x02, 0x63, 0x00, z as u8 + 1, 0x00, 0x00]), op(&color)]
            }).collect(),
        }
    }
}

/// Reenvio mesmo sem mudança: se o chip reinicia, a cor certa volta em poucos segundos.
const KEEP_ALIVE: Duration = Duration::from_secs(3);
/// Espera precisa, como a dos temporizadores do app (a dos plugins arredonda para ~16 ms). Nunca menos que o pedido.
fn sleep(ms: f64) { if ms > 0.0 { std::thread::sleep(Duration::from_secs_f64(ms / 1000.0)); } }
/// Falhas seguidas até desistir e pedir uma nova busca (contexto da ADL perdido, driver reiniciado).
const FATAL_ERRORS: u32 = 10;

pub enum Event { Error(bool), Fatal(String) }
#[derive(Default)]
struct Live { resend: Option<Vec<Color>>, pending: Option<Vec<Color>>, last: Option<Vec<Color>>, inited: bool, busy: bool, last_at: Option<Instant>, dead: bool, closed: bool }
type Shared = (Mutex<Live>, Condvar);
fn lock(s: &Shared) -> MutexGuard<'_, Live> { s.0.lock().unwrap_or_else(|e| e.into_inner()) }

/// Um controlador vivo: envia num ritmo que o chip aguenta, na thread dele (as pausas dos Red Devil travariam os outros
/// aparelhos). Sempre a cor MAIS RECENTE: quadros intermediários são descartados.
pub struct Controller { pub card: Card, pub serial: u64, live: Arc<Shared> }
impl Controller {
    pub fn new(bus: Bus, card: Card, serial: u64, notify: impl Fn(Event) + Send + 'static) -> Self {
        let live = Arc::new(Shared::default());
        let (c, l) = (card.clone(), live.clone());
        std::thread::Builder::new().name("Alado placa de vídeo".into()).stack_size(256 << 10).spawn(move || pump(&bus, &c, &l, notify)).expect("thread da placa de vídeo");
        Self { card, serial, live }
    }
    pub fn dead(&self) -> bool { lock(&self.live).dead }
    pub fn set(&self, colors: &[Color]) {
        let mut l = lock(&self.live);
        if l.dead { return; }
        l.pending = Some((0..self.card.leds).map(|i| colors[i % colors.len()]).collect());
        self.live.1.notify_one();
    }
    /// Sem mudança há 3 s, reenvia a última cor completa (com o início).
    pub fn keep_alive(&self) {
        let mut l = lock(&self.live);
        if l.dead || l.busy || l.resend.is_some() || l.pending.is_some() || l.last_at.is_some_and(|t| t.elapsed() < KEEP_ALIVE) { return; }
        let Some(colors) = l.last.take() else { return };
        (l.inited, l.last_at, l.resend) = (false, Some(Instant::now()), Some(colors));
        self.live.1.notify_one();
    }
    pub fn reinit(&self) { let mut l = lock(&self.live); (l.inited, l.last) = (false, None); }
}
impl Drop for Controller { fn drop(&mut self) { lock(&self.live).closed = true; self.live.1.notify_one(); } }

fn pump(bus: &Bus, card: &Card, live: &Shared, notify: impl Fn(Event)) {
    let mut errors = 0;
    loop {
        let (colors, ops) = {
            let mut l = lock(live);
            let colors = loop {
                if let Some(c) = l.resend.take().or_else(|| l.pending.take()) { break c; }
                if l.closed { return; }
                l.busy = false;
                l = live.1.wait(l).unwrap_or_else(|e| e.into_inner());
            };
            l.busy = true;
            let mut ops = if l.inited { vec![] } else { card.init() };
            ops.extend(card.frame(&colors, l.last.as_deref().filter(|_| l.inited)));
            (colors, ops)
        };
        let ok = ops.iter().all(|(b, ms)| { let ok = bus.write(card.addr, b); if ok { sleep(*ms); } ok });
        let mut l = lock(live);
        if ok {
            (l.inited, l.last, l.last_at) = (true, Some(colors), Some(Instant::now()));
            drop(l);
            if errors > 0 { errors = 0; notify(Event::Error(false)); }
        } else {
            // não entrou: na próxima refaz o início e manda tudo de novo (a cor mais nova, se chegou outra)
            (l.inited, l.last) = (false, None);
            l.pending.get_or_insert(colors);
            errors += 1;
            if errors >= FATAL_ERRORS { (l.dead, l.pending) = (true, None); drop(l); notify(Event::Fatal(card.name.clone())); return; }
            drop(l);
            if errors >= 3 { notify(Event::Error(true)); sleep(1000.0); }
        }
        sleep(if card.leds > 4 { 1.0 } else { 15.0 }); // ~60 escritas/s no máximo nos chips simples
    }
}
