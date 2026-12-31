//! Fonte "wled": controladoras de fita ESP32/ESP8266 na rede.
//! Ao vivo: "realtime UDP" do WLED, porta 21324. DNRGB = [4, segundos até voltar ao efeito próprio, índice inicial (2 bytes),
//! R,G,B…], até 489 LEDs por pacote. Gravar: API JSON oficial (preset + preset ao ligar).
//! Cada fita tem uma thread: a busca do nome na rede pode demorar e não pode segurar os outros aparelhos.
use super::{devices::{led_names, line, sample}, plugin::safe_id, Core, Device, Kind, Msg};
use crate::base::{http, js};
use serde_json::{json, Value};
use std::{io, net::{SocketAddr, ToSocketAddrs, UdpSocket}, sync::{mpsc::{channel, Sender}, Arc}, time::Duration};

pub const MAX_LEDS: i32 = 4096;
const PORT: u16 = 21324;
const PER_PACKET: usize = 489;
const TIMEOUT_S: u8 = 2; // a fita volta ao efeito dela depois disso; as cores paradas são reenviadas a cada ~1 s
const RETRY_MS: f64 = 5000.0;
const PRESET: u32 = 250;
const FX: [(&str, u32); 3] = [("static", 0), ("breathe", 2), ("rainbow", 9)];

pub struct WledRt { host: String, name: String, leds: usize, desc: Value, retry_at: f64, serial: u64, tx: Sender<Vec<u8>> }
#[derive(Default)]
pub struct State { list: Vec<Value>, sock: Option<Arc<UdpSocket>>, serial: u64 }

/// Erro com o texto que o app sempre mostrou (nomes do Node).
fn send_error(e: &io::Error, at: &SocketAddr) -> String {
    let code = match e.raw_os_error() { Some(10013) => "EACCES", Some(10022) => "EINVAL", Some(10040) => "EMSGSIZE", Some(10049) => "EADDRNOTAVAIL", Some(10050) => "ENETDOWN", Some(10051) => "ENETUNREACH", Some(10055) => "ENOBUFS", Some(10065) => "EHOSTUNREACH", _ => "UNKNOWN" };
    format!("send {code} {at}")
}
fn send_frame(sock: &UdpSocket, host: &str, rgb: &[u8]) -> Result<(), String> {
    let unknown = |code: &str| format!("getaddrinfo {code} {host}");
    let at = (host, PORT).to_socket_addrs().map_err(|e| unknown(if e.raw_os_error() == Some(11002) { "EAI_AGAIN" } else { "ENOTFOUND" }))?.find(SocketAddr::is_ipv4).ok_or_else(|| unknown("ENOTFOUND"))?;
    let mut r = Ok(());
    for (i, c) in rgb.chunks(PER_PACKET * 3).enumerate() {
        let start = (i * PER_PACKET) as u16;
        let pkt = [&[4, TIMEOUT_S, (start >> 8) as u8, start as u8], c].concat();
        if let Err(e) = sock.send_to(&pkt, at) { r = Err(send_error(&e, &at)); }
    }
    r
}

impl Core {
    fn wleds(&self) -> Vec<usize> { (0..self.devices.len()).filter(|i| matches!(self.devices[*i].kind, Kind::Wled(_))).collect() }
    fn wled(&self, i: usize) -> &WledRt { let Kind::Wled(w) = &self.devices[i].kind else { unreachable!() }; w }
    fn wled_mut(&mut self, i: usize) -> &mut WledRt { let Kind::Wled(w) = &mut self.devices[i].kind else { unreachable!() }; w }
    fn wled_name(&self, w: &WledRt) -> String { if w.name.is_empty() { self.i18n.tv("engine.wledStrip", json!({ "host": w.host }).as_object()) } else { w.name.clone() } }

    pub(super) fn wled_configure(&mut self, p: &Value) {
        let Some(l) = p.get("wled") else { return };
        self.wled.list = l.as_array().into_iter().flatten().filter(|w| js::truthy(w.get("host")) && js::to_number(w.get("ledCount")) > 0.0).cloned().collect();
        self.wled_apply();
    }
    pub(super) fn wled_apply(&mut self) {
        self.devices.retain(|d| !matches!(d.kind, Kind::Wled(_)));
        let list = self.wled.list.clone();
        if !list.is_empty() && self.wled.sock.is_none() { self.wled.sock = UdpSocket::bind("0.0.0.0:0").map_err(|e| crate::error!("[engine] WLED: {e}")).ok().map(Arc::new); }
        for w in list {
            let host = js::to_str(&w["host"]);
            let id = format!("wled:{}", safe_id(&host));
            let on = self.is_enabled(&id);
            self.wled.serial += 1;
            let mut rt = WledRt { name: Some(&w["name"]).filter(|n| js::truthy(Some(n))).map(js::to_str).unwrap_or_default(), leds: (js::to_number(w.get("ledCount")) as i64 as i32).clamp(0, MAX_LEDS) as usize, desc: Value::Null, retry_at: 0.0, serial: self.wled.serial, tx: self.wled_thread(host.clone(), self.wled.serial), host };
            rt.desc = line(&self.wled_name(&rt), &led_names(rt.leds), false, "ledstrip", "WLED", 1.0);
            rt.desc["frameRate"] = 60.into(); // sem limite no motor: vai a cada quadro novo
            let mut d = Device::new(id, false, Kind::Wled(Box::new(rt)));
            (d.enabled, d.status, d.error, d.fresh) = (Some(on), if on { "running" } else { "disabled" }, Some(Value::Null), true);
            self.put(d);
        }
        self.push_devices();
    }
    /// Sempre a cor mais recente: o que se acumular numa busca de nome demorada é descartado. Termina com o aparelho.
    fn wled_thread(&self, host: String, serial: u64) -> Sender<Vec<u8>> {
        let (tx, rx) = channel::<Vec<u8>>();
        let (core, sock) = (self.tx.clone(), self.wled.sock.clone());
        std::thread::Builder::new().name("Alado WLED".into()).stack_size(256 << 10).spawn(move || {
            let mut ok = true;
            while let Ok(first) = rx.recv() {
                let rgb = rx.try_iter().last().unwrap_or(first);
                let Some(sock) = &sock else { continue };
                let r = send_frame(sock, &host, &rgb);
                if r.is_err() || !ok { ok = r.is_ok(); if core.send(Msg::Wled(serial, r)).is_err() { return; } }
            }
        }).expect("thread do WLED");
        tx
    }
    /// Fita fora do ar: mostra o erro no dispositivo e espera antes de tentar de novo.
    pub(super) fn wled_sent(&mut self, serial: u64, r: Result<(), String>) {
        let Some(i) = self.wleds().into_iter().find(|i| self.wled(*i).serial == serial) else { return };
        if r.is_err() { self.wled_mut(i).retry_at = self.now() + RETRY_MS; }
        let error = Some(r.err().map_or(Value::Null, Value::from));
        if error == self.devices[i].error { return; }
        if let Some(Value::String(e)) = &error { crate::error!("[engine] WLED: {e}"); }
        self.devices[i].error = error;
        self.publish(i);
    }
    fn wled_ready(&self, i: usize) -> bool { let d = &self.devices[i]; d.status == "running" && d.fresh && self.wled.sock.is_some() && self.frames.get(&d.id).is_some_and(|f| f.device.is_some()) }
    /// Quando há algo a enviar (ms), para o motor acordar.
    pub(super) fn wled_next(&self) -> f64 { self.wleds().into_iter().filter(|i| self.wled_ready(*i)).map(|i| self.wled(i).retry_at).fold(f64::INFINITY, f64::min) }
    pub(super) fn wled_render(&mut self, now: f64) {
        for i in self.wleds() {
            if !self.wled_ready(i) || now < self.wled(i).retry_at { continue; }
            self.devices[i].fresh = false;
            let rgb = self.line_colors(i, self.wled(i).leds).concat();
            if !rgb.is_empty() { let _ = self.wled(i).tx.send(rgb); }
        }
    }
    /// Cores de um aparelho de uma linha só; vazio enquanto não houver quadro.
    pub(super) fn line_colors(&self, i: usize, leds: usize) -> Vec<[u8; 3]> {
        self.frames.get(&self.devices[i].id).and_then(|f| f.device.as_ref()).map(|g| (0..leds).map(|k| sample(g, k, 0)).collect()).unwrap_or_default()
    }
    pub(super) fn wled_publish(&self, i: usize) -> Vec<(&'static str, Value)> {
        let w = self.wled(i);
        vec![("plugin", json!({ "name": self.i18n.t("engine.wledProvider"), "file": "" })), ("endpoint", json!({ "product": w.desc["name"], "manufacturer": "WLED", "location": format!("{}:{PORT} (UDP)", w.host) })),
            ("descriptor", w.desc.clone()), ("hardwareSave", json!({ "supported": true, "modes": FX.map(|f| f.0) }))]
    }
    pub(super) fn wled_relabel(&mut self) { for i in self.wleds() { let n = self.wled_name(self.wled(i)); self.wled_mut(i).desc["name"] = n.into(); } }
    /// Grava a cor média como preset e o carrega ao ligar. A resposta sai de outra thread: são três pedidos na rede.
    pub(super) fn wled_save(&self, i: usize, mode: &str, done: impl FnOnce(Value) + Send + 'static) {
        let colors = self.line_colors(i, self.wled(i).leds);
        if colors.is_empty() { return done(json!({ "ok": false, "detail": "", "error": self.i18n.t("engine.saveNoFrame") })); } // sem cores ainda: não grava preto
        let avg = [0, 1, 2].map(|k| js::num(js::round(colors.iter().map(|c| f64::from(c[k])).sum::<f64>() / colors.len() as f64)));
        let (host, fx) = (self.wled(i).host.clone(), FX.iter().find(|f| f.0 == mode).map_or(0, |f| f.1));
        std::thread::spawn(move || {
            let steps = [("state", json!({ "on": true, "seg": [{ "id": 0, "fx": fx, "sx": 128, "col": [avg, [0, 0, 0], [0, 0, 0]] }] })),
                ("state", json!({ "psave": PRESET, "n": "Alado", "ib": true, "sb": true })), // grava o estado acima no preset
                ("cfg", json!({ "def": { "ps": PRESET, "on": true } }))]; // e carrega ele ao ligar
            let r = steps.into_iter().try_for_each(|(path, body)| match http::post_json(&format!("http://{host}/json/{path}"), body.to_string(), Duration::from_secs(4))? { 200..=299 => Ok(()), s => Err(format!("HTTP {s}")) });
            done(match r { Ok(()) => json!({ "ok": true, "detail": format!("preset {PRESET}") }), Err(e) => json!({ "ok": false, "error": e }) });
        });
    }
}
