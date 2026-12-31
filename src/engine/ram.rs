//! Fonte "ram": o que o auxiliar SMBus controla (src/smbus): pentes de memória RGB e placas-mãe ASRock antigas.
//! O motor só entrega as cores ao auxiliar por um soquete local.
use super::{devices::{led_names, line, sample, Rate, Status}, Core, Device, Kind, Msg};
use crate::{base::js, smbus::protocol::{connect, Client, Event}};
use serde_json::{json, Map, Value};
use std::path::PathBuf;

const ORDERS: [&str; 6] = ["RGB", "RBG", "GRB", "GBR", "BRG", "BGR"];
const BOARD_MS: f64 = 100.0; // placa-mãe: 2 transferências e 2 ms de espera por zona — 10 quadros por segundo bastam
// Cada gravação num pente prende o processador do auxiliar por alguns ms. Então: no máximo 25/s, e quanto menor a diferença
// para o que o pente já mostra (maior canal), mais ela pode esperar. Um clarão ou batida vai na hora.
const GAP_MS: f64 = 40.0;
const WAIT: [(u8, f64); 2] = [(3, 300.0), (8, 90.0)]; // (diferença até, espera em ms)
const RETRY_MS: f64 = 500.0; // depois de uma gravação que falhou

pub struct RamRt { dimm: Value, index: usize, params: Map<String, Value>, desc: Value, error_at: Option<f64>, last: Option<(Vec<u8>, f64)> }
impl RamRt {
    fn is_board(&self) -> bool { self.dimm["kind"] == "asrock" }
    fn zones(&self) -> impl Iterator<Item = (&str, String, u64)> { self.dimm["zones"].as_array().into_iter().flatten().map(|z| { let (r, n) = (z["role"].as_str().unwrap_or(""), z["n"].as_u64().unwrap_or(0)); (r, if n > 0 { format!("{r}{n}") } else { r.into() }, n) }) }
}
/// Conectores: cada um é posicionado à parte no layout.
fn is_header(role: &str) -> bool { matches!(role, "header1" | "header2" | "argb") }

pub struct State { enabled: bool, conn: PathBuf, client: Option<Client>, serial: u64, due: Rate, status: Status }
impl State { pub fn new() -> Self { Self { enabled: false, conn: PathBuf::new(), client: None, serial: 0, due: Rate::new(GAP_MS), status: Status::new("ram", json!({ "connected": false })) } } }

impl Core {
    fn rams(&self) -> Vec<usize> { (0..self.devices.len()).filter(|i| matches!(self.devices[*i].kind, Kind::Ram(_))).collect() }
    fn ram(&self, i: usize) -> &RamRt { let Kind::Ram(r) = &self.devices[i].kind else { unreachable!() }; r }
    fn ram_mut(&mut self, i: usize) -> &mut RamRt { let Kind::Ram(r) = &mut self.devices[i].kind else { unreachable!() }; r }

    pub(super) fn ram_announce(&self) { self.ram.status.announce(&self.out) }
    pub(super) fn ram_configure(&mut self, p: &Value) {
        let Some(r) = p["ram"].as_object() else { return };
        if let Some(v) = r.get("enabled") { self.ram.enabled = js::truthy(Some(v)); }
        if let Some(f) = r.get("connFile").and_then(Value::as_str) { self.ram.conn = f.into(); }
        if self.ram.enabled { self.ram_connect(); } else { self.ram_shutdown(); }
    }
    pub(super) fn ram_connect(&mut self) {
        if !self.ram.enabled || self.ram.client.is_some() { return; }
        self.ram.serial += 1;
        let (tx, serial) = (self.tx.clone(), self.ram.serial);
        self.ram.client = connect(&self.ram.conn, move |e| { let _ = tx.send(Msg::Ram(serial, e)); });
    }
    pub(super) fn ram_shutdown(&mut self) { if let Some(c) = &self.ram.client { c.close(); } }
    pub(super) fn ram_redetect(&self) { self.ram_send(&json!({ "cmd": "detect" })) }
    fn ram_send(&self, v: &Value) { if let Some(c) = &self.ram.client { c.send(v); } }

    pub(super) fn ram_event(&mut self, serial: u64, e: Event) {
        if serial != self.ram.serial { return; }
        match e {
            Event::Message(m) if m["type"] == "hello" => self.ram_hello(&m),
            Event::Message(m) if m["type"] == "error" => {
                let Some(i) = m["addr"].as_u64().and_then(|a| self.index(&format!("ram:{a:x}"))) else { return };
                // a cor não chegou ao pente: manda de novo daqui a pouco (barramento ocupado costuma ser passageiro)
                let now = self.now();
                let r = self.ram_mut(i);
                (r.last, r.error_at) = (None, Some(now));
                self.devices[i].fresh = true;
                if self.devices[i].error.as_ref() != Some(&m["error"]) { self.devices[i].error = Some(m["error"].clone()); self.publish(i); }
            }
            Event::Message(_) => {}
            Event::Closed => {
                self.ram.client = None;
                let changed = self.ram_remove();
                self.ram.status.set(json!({ "connected": false }), &self.out);
                if changed { self.push_devices(); }
            }
        }
    }
    /// Os quadros ficam: o aparelho que volta com a mesma id já tem cores, sem esperar a janela.
    fn ram_remove(&mut self) -> bool { let n = self.devices.len(); self.devices.retain(|d| !matches!(d.kind, Kind::Ram(_))); n != self.devices.len() }
    fn ram_hello(&mut self, m: &Value) {
        self.ram_remove();
        let dimms = m["dimms"].as_array().cloned().unwrap_or_default();
        let count = dimms.len();
        for (index, dimm) in dimms.into_iter().enumerate() {
            let id = format!("ram:{:x}", dimm["addr"].as_u64().unwrap_or(0));
            let params = self.setting(&id, "params").and_then(Value::as_object).cloned().unwrap_or_default();
            let on = self.is_enabled(&id);
            let mut r = RamRt { dimm, index, params, desc: Value::Null, error_at: None, last: None };
            r.desc = self.ram_describe(&r);
            let mut d = Device::new(id, false, Kind::Ram(Box::new(r)));
            (d.enabled, d.status, d.error, d.fresh) = (Some(on), if on { "running" } else { "disabled" }, Some(Value::Null), true);
            self.devices.push(d);
        }
        let error = Some(&m["error"]).filter(|e| js::truthy(Some(e))).cloned().unwrap_or_default();
        self.ram.status.set(json!({ "connected": true, "bus": m["bus"], "error": error, "count": count }), &self.out);
        self.push_devices();
    }

    fn ram_describe(&self, r: &RamRt) -> Value {
        let name = r.dimm["name"].as_str().unwrap_or("");
        if !r.is_board() {
            let shown = self.i18n.tv("ram.dimmName", json!({ "name": name, "n": r.index + 1 }).as_object());
            return line(&shown, &led_names(r.dimm["leds"].as_u64().unwrap_or(0) as usize), true, "ram", "Alado", 8.0);
        }
        // placa-mãe: os LEDs dela numa linha e cada conector como parte separada, para pôr a fita ou a fan no lugar dela
        let zone = |role: &str, n: u64| self.i18n.t(&format!("ram.zone.{role}")) + &if n > 0 { format!(" {n}") } else { String::new() };
        let own: Vec<String> = r.zones().filter(|z| !is_header(z.0)).map(|z| zone(z.0, z.2)).collect();
        let mut d = line(name, &own, false, "motherboard", "Alado", 12.0);
        d["size"] = json!([own.len().max(1), 1]);
        d["subdevices"] = r.zones().filter(|z| is_header(z.0)).map(|z| { let n = zone(z.0, z.2); json!({ "name": z.1, "displayName": n, "size": [3, 3], "ledNames": [n], "ledPositions": [[1, 1]], "image": "" }) }).collect();
        let order = |p: &str, label: &str| json!({ "property": p, "group": "avançado", "label": self.i18n.t(label), "type": "combobox", "values": ORDERS, "default": "RGB" });
        let mut params = vec![];
        if r.zones().any(|z| z.0.starts_with("header")) { params.push(order("headerOrder", "ram.headerOrder")); }
        if r.zones().any(|z| z.0 == "argb") { params.push(order("argbOrder", "ram.argbOrder")); }
        d["parameters"] = params.into();
        d
    }
    pub(super) fn ram_relabel(&mut self) { for i in self.rams() { let d = self.ram_describe(self.ram(i)); self.ram_mut(i).desc = d; } }

    /// Cores na ordem que o auxiliar espera. None enquanto não houver quadro.
    fn ram_colors(&self, i: usize) -> Option<Vec<u8>> {
        let (f, r) = (self.frames.get(&self.devices[i].id)?, self.ram(i));
        if !r.is_board() {
            let g = f.device.as_ref()?;
            let n = r.dimm["leds"].as_u64().unwrap_or(0) as usize;
            return (n > 0).then(|| (0..n).flat_map(|k| sample(g, 0, n - 1 - k)).collect());
        }
        let mut own = 0;
        let mut out = vec![];
        for (role, name, _) in r.zones() {
            if !is_header(role) { out.extend(f.device.as_ref().map_or([0; 3], |g| sample(g, own, 0))); own += 1; continue; }
            let c = f.subs.iter().find(|s| s.0 == name).map_or([0; 3], |s| sample(&s.1, 1, 1));
            // ordem de cor da fita ligada ao conector
            let order = r.params.get(if role == "argb" { "argbOrder" } else { "headerOrder" }).and_then(Value::as_str).filter(|o| ORDERS.contains(o)).unwrap_or("RGB");
            out.extend(order.bytes().map(|l| c[match l { b'R' => 0, b'G' => 1, _ => 2 }]));
        }
        (!out.is_empty()).then_some(out)
    }
    /// Há cor esperando a vez: o motor precisa acordar no próximo tique.
    pub(super) fn ram_waiting(&self) -> bool { self.ram.client.is_some() && self.rams().into_iter().any(|i| { let d = &self.devices[i]; d.status == "running" && d.fresh && self.frames.contains_key(&d.id) }) }
    pub(super) fn ram_render(&mut self, now: f64) {
        if self.ram.client.is_none() || !self.ram.due.due(now) { return; }
        for i in self.rams() {
            let (d, r) = (&self.devices[i], self.ram(i));
            let since = r.error_at.map(|t| now - t);
            if d.status != "running" || !d.fresh || since.is_some_and(|s| s < RETRY_MS) { continue; }
            // o auxiliar só avisa quando falha: erro que não se repetiu em 3 s de envios já passou
            if js::truthy(d.error.as_ref()) && since.is_some_and(|s| s > 3000.0) { self.devices[i].error = Some(Value::Null); self.publish(i); }
            let r = self.ram(i);
            if r.is_board() && r.last.as_ref().is_some_and(|l| now - l.1 < BOARD_MS) { continue; }
            let Some(rgb) = self.ram_colors(i) else { continue };
            // só envia quando muda de forma visível (SMBus é lento); diferença pequena fica para quando a espera dela passar
            let last = self.ram(i).last.as_ref().filter(|l| l.0.len() == rgb.len());
            let max = last.map(|l| rgb.iter().zip(&l.0).map(|(a, b)| a.abs_diff(*b)).max().unwrap_or(0));
            let wait = max.is_some_and(|m| m > 0 && WAIT.iter().find(|w| m <= w.0).is_some_and(|w| last.is_some_and(|l| now - l.1 < w.1)));
            self.devices[i].fresh = wait;
            if wait || max == Some(0) { continue; }
            let msg = json!({ "cmd": "colors", "addr": self.ram(i).dimm["addr"], "rgb": rgb });
            self.ram_mut(i).last = Some((rgb, now));
            self.ram_send(&msg);
        }
    }
    pub(super) fn ram_publish(&self, i: usize) -> Vec<(&'static str, Value)> {
        let r = self.ram(i);
        let maker = r.dimm["vendor"].as_str().filter(|v| !v.is_empty()).unwrap_or("Corsair");
        let mut endpoint = json!({ "product": r.dimm["name"], "manufacturer": maker, "location": format!("SMBus 0x{:x}", r.dimm["addr"].as_u64().unwrap_or(0)) });
        if let Some(f) = r.dimm.get("firmware") { endpoint["firmware"] = f.clone(); }
        // Corsair: sem gravação documentada. ENE: gravar gasta a flash do chip — não usado. ASRock: não é documentado.
        vec![("plugin", json!({ "name": self.i18n.t("engine.ramPlugin"), "file": "" })), ("endpoint", endpoint), ("descriptor", r.desc.clone()), ("hardwareSave", json!({ "supported": false, "reason": if r.is_board() { "board" } else { "ram" } }))]
    }
    /// Ligado ou desligado: a próxima cor vai inteira.
    pub(super) fn ram_forget(&mut self, i: usize) { self.ram_mut(i).last = None; }
    pub(super) fn ram_set_param(&mut self, i: usize, name: &str, value: Option<&Value>) { if let Some(v) = value { self.ram_mut(i).params.insert(name.into(), v.clone()); } }
}
