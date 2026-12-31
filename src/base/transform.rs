//! Ajuste da imagem (esticar, girar, mover): { sx, sy, rot, x, y }. Mesma regra de common/transform.mjs, que a janela usa.
use super::js::{num, round as js_round, to_number};
use serde_json::{json, Value};
pub const MIN_S: f64 = 0.2;
pub const MAX_S: f64 = 4.0;
pub const MAX_OFF: f64 = 10.0;
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Transform { pub sx: f64, pub sy: f64, pub rot: f64, pub x: f64, pub y: f64 }

fn round(v: f64, d: i32) -> f64 { let k = 10f64.powi(d); js_round(v * k) / k }
fn norm_rot(a: f64) -> f64 { let r = ((a % 360.0) + 540.0) % 360.0 - 180.0; if r == -180.0 { 180.0 } else { r } }

impl Transform {
    /// Dentro dos limites; número inválido vira o padrão.
    pub fn clean(sx: f64, sy: f64, rot: f64, x: f64, y: f64) -> Self {
        let n = |v: f64, d: f64| if v.is_finite() { v } else { d };
        let s = |v| round(n(v, 1.0).max(MIN_S).min(MAX_S), 3);
        let off = |v| round(n(v, 0.0).max(-MAX_OFF).min(MAX_OFF), 3);
        Transform { sx: s(sx), sy: s(sy), rot: round(norm_rot(n(rot, 0.0)), 1), x: off(x), y: off(y) }
    }
    pub fn from(v: &Value) -> Self { let g = |k: &str| to_number(v.get(k)); Self::clean(g("sx"), g("sy"), g("rot"), g("x"), g("y")) }
    pub fn json(&self) -> Value { json!({ "sx": num(self.sx), "sy": num(self.sy), "rot": num(self.rot), "x": num(self.x), "y": num(self.y) }) }
    /// "Ajuste à tela" antigo (fill/contain) convertido para o equivalente sobre Preencher.
    pub fn fit_to_cover(self, fit: &str, mw: f64, mh: f64, w: f64, h: f64) -> Self {
        if !(mw > 0.0 && mh > 0.0 && w > 0.0 && h > 0.0) || (fit != "contain" && fit != "fill") { return self; }
        let cover = (w / mw).max(h / mh);
        let kx = if fit == "contain" { (w / mw).min(h / mh) / cover } else { (w / mw) / cover };
        let ky = if fit == "contain" { kx } else { (h / mh) / cover };
        Self::clean(self.sx * kx, self.sy * ky, self.rot, self.x, self.y)
    }
}
