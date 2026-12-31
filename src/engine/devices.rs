//! Peças comuns às fontes de aparelhos simples: descritor em linha, cores de cada LED, ritmo e estado de conexão.
use super::{plugin::host::Grid, Out};
use serde_json::{json, Map, Value};

/// Aparelho de uma linha só (pente de memória, fita, zonas de placa de vídeo). `vertical`: o LED 1 fica embaixo.
pub fn line(name: &str, leds: &[String], vertical: bool, kind: &str, publisher: &str, scale: f64) -> Value {
    let n = leds.len();
    json!({
        "name": name, "size": if vertical { [1, n] } else { [n, 1] }, "ledNames": leds,
        "ledPositions": (0..n).map(|k| if vertical { [0, n - 1 - k] } else { [k, 0] }).collect::<Vec<_>>(),
        "image": "", "deviceType": kind, "publisher": publisher, "defaultPosition": null, "defaultScale": crate::base::js::num(scale),
        "subdevices": [], "channels": [], "parameters": [], "frameRate": 30
    })
}
pub fn led_names(n: usize) -> Vec<String> { (1..=n).map(|k| format!("LED {k}")).collect() }
/// Cor de um LED no quadro (0 fora dele).
pub fn sample(g: &Grid, x: usize, y: usize) -> [u8; 3] { let i = (y * g.w as usize + x) * 3; [0, 1, 2].map(|k| g.data.get(i + k).copied().unwrap_or(0)) }

/// Limita o ritmo de envio.
pub struct Rate { ms: f64, last: f64 }
impl Rate {
    pub fn new(ms: f64) -> Self { Self { ms, last: 0.0 } }
    pub fn next(&self) -> f64 { self.last + self.ms }
    pub fn due(&mut self, now: f64) -> bool { if now < self.next() { return false; } self.last = now; true }
}
/// Estado de conexão que só vai à janela quando muda.
pub struct Status { kind: &'static str, cur: Map<String, Value> }
impl Status {
    pub fn new(kind: &'static str, first: Value) -> Self { Self { kind, cur: first.as_object().cloned().unwrap_or_default() } }
    pub fn announce(&self, out: &Out) { out(self.kind, Value::Object(self.cur.clone())) }
    pub fn set(&mut self, patch: Value, out: &Out) {
        let Value::Object(p) = patch else { return };
        if p.iter().all(|(k, v)| self.cur.get(k) == Some(v)) { return; }
        self.cur.extend(p);
        self.announce(out);
    }
}
