//! RGB que fica no SMBus: pentes de memória (Corsair e ENE/"Aura Sync") e placas-mãe ASRock (Polychrome).
//! O acesso é feito por um processo auxiliar elevado; o motor só manda as cores por um soquete local.
pub mod asrock;
pub mod bus;
pub mod corsair;
pub mod ene;
pub mod helper;
pub mod pawnio;
pub mod protocol;
use serde_json::{json, Value};

/// Erro com o texto técnico (log) e, quando interessa à pessoa, a chave do texto traduzido.
#[derive(Debug, Clone, Default)]
pub struct Fail { pub msg: String, pub code: Option<u32>, pub text: Option<(&'static str, Value)> }
impl Fail {
    pub fn new(msg: impl Into<String>) -> Self { Self { msg: msg.into(), code: None, text: None } }
    pub fn text(mut self, key: &'static str, vars: Value) -> Self { self.text = Some((key, vars)); self }
}
pub type Res<T> = Result<T, Fail>;
pub type Log<'a> = &'a mut dyn FnMut(String);

/// Um aparelho encontrado no barramento.
#[derive(Debug, Clone)]
pub struct Dimm { pub addr: u8, pub name: String, pub leds: usize, pub firmware: String, pub pid: Option<u16>, pub vendor: &'static str, pub chip: Chip }
#[derive(Debug, Clone)]
pub enum Chip {
    Corsair { reverse: bool },
    Ene { direct_reg: u16, direct: bool, prev: Option<Vec<u8>> },
    /// `aux`: está no barramento auxiliar do chipset, e não no das memórias.
    Asrock { family: u8, zones: Vec<(&'static str, u8)>, selects: Vec<u8>, aux: bool, prev: Option<Vec<u8>> },
}
impl Dimm {
    /// Como vai ao app na mensagem "hello".
    pub fn json(&self) -> Value {
        let mut v = json!({ "addr": self.addr, "name": self.name, "leds": self.leds, "firmware": self.firmware, "pid": self.pid });
        v["kind"] = match self.chip { Chip::Corsair { .. } => "corsair", Chip::Ene { .. } => "ene", Chip::Asrock { .. } => "asrock" }.into();
        v["vendor"] = self.vendor.into();
        if let Chip::Asrock { zones, .. } = &self.chip { v["zones"] = zones.iter().map(|(role, n)| json!({ "role": role, "n": n })).collect(); }
        v
    }
}
