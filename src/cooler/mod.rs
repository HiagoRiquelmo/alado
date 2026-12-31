//! Tela de watercoolers: encontra o cooler e manda quadros JPEG para ela.
//! Hoje fala o protocolo das telas Gamdias (docs/protocolo-tela-gamdias.md do app original).
//! Uma thread própria conversa com a tela, um pedido de cada vez: um comando no meio de uma imagem viraria parte dela.
pub mod gamdias;
pub mod sys;
#[cfg(feature = "tela-falsa")]
pub mod falsa;
use crate::base::{i18n::I18n, js};
use gamdias::{Conn, Info};
use serde_json::{json, Value};
use std::{sync::{atomic::{AtomicBool, AtomicU32, Ordering::SeqCst}, mpsc::{channel, Sender}, Arc, Mutex}, time::{Duration, Instant}};

/// Falha com causa conhecida, para a tela dizer o que fazer. `code`: busy (porta aberta por outro programa), gone (sumiu),
/// open (outra falha ao abrir), no-response, protocol (resposta inesperada) ou send (falha ao mandar imagem).
#[derive(Debug, Clone)]
pub struct Fault { pub code: &'static str, pub message: String }
pub type Res<T> = Result<T, Fault>;

/// Porta aberta. Fecha ao ser descartada.
pub trait Serial: Send {
    /// Err: quantos bytes foram.
    fn write(&mut self, b: &[u8]) -> Result<(), usize>;
    /// O que já chegou; sem nada, espera até `ms` pelo primeiro byte.
    fn read(&mut self, ms: u32) -> Vec<u8>;
}
/// O que vem do Windows. Os testes trocam por uma tela simulada.
pub trait Sys: Send + Sync {
    /// Portas COM ativas dos modelos conhecidos: (porta, modelo).
    fn serial_ports(&self) -> Vec<(String, &'static str)>;
    fn hid(&self) -> &dyn crate::engine::hid::Api;
    /// Err: código de erro do Windows.
    fn open_serial(&self, name: &str) -> Result<Box<dyn Serial>, u32>;
    /// Nada encontrado: o que o Windows mostra do USB.
    fn diagnose(&self) -> Value;
}
pub type Text = Arc<Mutex<I18n>>;
fn hold<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> { m.lock().unwrap_or_else(|e| e.into_inner()) }
pub fn tr(t: &Text, key: &str, vars: Value) -> String { hold(t).tv(key, vars.as_object()) }

type Reply = Box<dyn FnOnce(Value) + Send>;
enum Ask { Status(bool, Reply), Ready(Reply), Frame(Vec<u8>, Reply), Brightness, Close(bool, Reply) }
#[derive(Default)]
struct Shared { busy: AtomicBool, closes: AtomicU32, brightness: Mutex<f64> }
pub struct Cooler { tx: Sender<Ask>, shared: Arc<Shared>, text: Text }

impl Cooler {
    /// `on_state`: { connected, device, error: { code, message } | null } a cada mudança.
    pub fn new(sys: Arc<dyn Sys>, i18n: I18n, brightness: f64, on_state: impl Fn(Value) + Send + 'static) -> Self {
        let (tx, rx) = channel();
        let (shared, text) = (Arc::new(Shared { brightness: Mutex::new(brightness), ..Shared::default() }), Arc::new(Mutex::new(i18n)));
        let mut w = Worker { sys, text: text.clone(), shared: shared.clone(), on_state: Box::new(on_state), conn: None, state: json!({ "connected": false, "device": null, "error": null }), retry_after: Instant::now(), misses: 0 };
        std::thread::Builder::new().name("Alado watercooler".into()).spawn(move || while let Ok(a) = rx.recv() { w.serve(a); }).expect("thread");
        Cooler { tx, shared, text }
    }
    pub fn set_language(&self, i: I18n) { *hold(&self.text) = i; }
    /// Situação para a aba, tentando conectar de verdade (com o envio desligado, só procura: abrir a porta tiraria a tela
    /// do modo dela).
    pub fn status(&self, enabled: bool, r: impl FnOnce(Value) + Send + 'static) { let _ = self.tx.send(Ask::Status(enabled, Box::new(r))); }
    /// Tamanho da tela conectada, ou null. Barato: só procura de fato de tempos em tempos.
    pub fn ready(&self, r: impl FnOnce(Value) + Send + 'static) { let _ = self.tx.send(Ask::Ready(Box::new(r))); }
    /// Um quadro JPEG. false só se não há cooler; quadro que chega com o anterior ainda indo é descartado.
    pub fn frame(&self, jpeg: Vec<u8>, r: impl FnOnce(Value) + Send + 'static) {
        if self.shared.busy.swap(true, SeqCst) { return r(true.into()); }
        let _ = self.tx.send(Ask::Frame(jpeg, Box::new(r)));
    }
    pub fn brightness(&self, v: f64) { *hold(&self.shared.brightness) = v; let _ = self.tx.send(Ask::Brightness); }
    /// Desliga, cancelando uma conexão em andamento. `r`: a porta já foi solta.
    pub fn close(&self, r: impl FnOnce(Value) + Send + 'static) { self.shared.closes.fetch_add(1, SeqCst); let _ = self.tx.send(Ask::Close(true, Box::new(r))); }
}

struct Worker { sys: Arc<dyn Sys>, text: Text, shared: Arc<Shared>, on_state: Box<dyn Fn(Value) + Send>, conn: Option<Conn>, state: Value, retry_after: Instant, misses: u32 }
impl Worker {
    fn serve(&mut self, a: Ask) {
        match a {
            Ask::Status(on, r) => self.status(on, r),
            Ask::Ready(r) => r(if self.ensure(false) { self.conn.as_ref().map_or(Value::Null, |c| json!({ "width": c.info.model.width, "height": c.info.model.height })) } else { Value::Null }),
            Ask::Frame(b, r) => { let ok = self.frame(&b); self.shared.busy.store(false, SeqCst); r(ok.into()); }
            Ask::Brightness => { let v = self.level(); if let Some(c) = &mut self.conn { let _ = c.brightness(v); } }
            Ask::Close(report, r) => { self.close(report); r(Value::Null); }
        }
    }
    fn level(&self) -> f64 { *hold(&self.shared.brightness) }
    fn set_state(&mut self, p: Value) {
        if let (Value::Object(s), Value::Object(p)) = (&mut self.state, p) { s.extend(p); }
        (self.on_state)(self.state.clone());
    }
    fn status(&mut self, enabled: bool, r: Reply) {
        if !enabled {
            if let Some(i) = gamdias::detect(&*self.sys).first() { return r(json!({ "state": "disabled", "device": { "name": i.model.name, "port": i.path, "kind": i.kind(), "width": i.model.width, "height": i.model.height } })); }
        }
        if self.ensure(true) { if let Some(c) = &self.conn { return r(json!({ "state": "connected", "device": c.device })); } }
        let e = &self.state["error"];
        if e["code"].as_str().is_some_and(|c| c != "missing") { return r(json!({ "state": e["code"], "device": self.state["device"], "error": e["message"] })); }
        // o PowerShell leva até um segundo: não segura a fila
        let sys = self.sys.clone();
        std::thread::spawn(move || r(sys.diagnose()));
    }
    /// Conecta se preciso. Sem cooler, procura de novo só depois de 15 s, dobrando a cada busca vazia até 2 min (cada uma
    /// lê o registro e lista o USB; o app fica ligado o dia todo).
    fn ensure(&mut self, force: bool) -> bool {
        if self.conn.is_some() { return true; }
        if !force && Instant::now() < self.retry_after { return false; }
        self.retry_after = Instant::now() + Duration::from_millis((15_000u64 << self.misses).min(120_000));
        let turn = self.shared.closes.load(SeqCst);
        let found = gamdias::detect(&*self.sys);
        let Some(first) = found.first().cloned() else {
            self.misses = (self.misses + 1).min(3);
            self.set_state(json!({ "connected": false, "device": null, "error": { "code": "missing", "message": null } }));
            return false;
        };
        self.misses = 0;
        let mut last = Fault { code: "open", message: String::new() };
        for info in found { // mais de uma porta ou caminho: usa o primeiro que conversar
            match self.connect(info) {
                Ok(mut c) => {
                    if turn != self.shared.closes.load(SeqCst) { c.close(); return false; } // desligado enquanto conectava
                    let d = c.device.clone();
                    self.conn = Some(c);
                    self.set_state(json!({ "connected": true, "device": d, "error": null }));
                    return true;
                }
                Err(e) => last = e,
            }
        }
        self.set_state(json!({ "connected": false, "device": { "name": first.model.name, "port": first.path, "kind": first.kind() }, "error": { "code": last.code, "message": last.message } }));
        false
    }
    fn connect(&self, info: Info) -> Res<Conn> {
        let mut c = Conn::open(&*self.sys, info, self.text.clone())?;
        let sent = self.level();
        if let Err(e) = c.brightness(sent) { c.close(); return Err(e); }
        let now = self.level();
        if now != sent { let _ = c.brightness(now); } // mudou enquanto conectava
        Ok(c)
    }
    fn frame(&mut self, jpeg: &[u8]) -> bool {
        if !self.ensure(false) { return false; }
        let Some(Err(e)) = self.conn.as_mut().map(|c| c.frame(jpeg)) else { return true };
        let m = tr(&self.text, "lcd.stopped", json!({ "error": e.message }));
        self.set_state(json!({ "connected": false, "error": { "code": "send", "message": m } }));
        self.close(false);
        self.retry_after = Instant::now() + Duration::from_secs(3); // cabo mexido ou cooler reiniciado: tenta logo de novo
        false
    }
    fn close(&mut self, report: bool) {
        self.retry_after = Instant::now();
        if let Some(mut c) = self.conn.take() { c.close(); }
        if report { self.set_state(json!({ "connected": false })); }
    }
}
/// Brilho dos ajustes como número.
pub fn level(v: Option<&Value>) -> f64 { js::to_number(v) }
