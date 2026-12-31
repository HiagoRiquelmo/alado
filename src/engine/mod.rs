//! Motor de aparelhos: guarda os dispositivos, recebe os quadros de cores da janela e os entrega a cada fonte.
//! Uma thread coordena; cada aparelho USB tem a dele. Fontes: plugin (USB e virtuais), memórias, WLED e placas de vídeo.
pub mod devices;
pub mod gpu;
pub mod hid;
pub mod plugin;
pub mod ram;
pub mod wled;
use crate::base::{clock, i18n::{self, I18n}, js};
use plugin::{host::Frame, PluginRt};
use serde_json::{json, Map, Value};
use std::{collections::HashMap, path::PathBuf, sync::{mpsc::{channel, Receiver, RecvTimeoutError, Sender}, Arc, Mutex}, time::{Duration, Instant}};

/// Recebe as mensagens do motor (tipo, conteúdo): 'devices', 'device', 'log'…
pub type Out = Arc<dyn Fn(&str, Value) + Send + Sync>;
/// Estado: a última de cada tipo vale; o app guarda para uma janela que recarregue.
pub const STATE_MESSAGES: [&str; 4] = ["devices", "catalog", "ram", "gpus"];
/// Comandos que a janela pode mandar.
pub const UI_COMMANDS: [&str; 9] = ["setEnabled", "setParam", "pulse", "reload", "getLogs", "clearLogs", "rescan", "ramRedetect", "hardwareSave"];

const MAX_LOG_LINES: usize = 600;
const KEEP_ALIVE_MS: f64 = 900.0; // a janela reenvia as cores paradas a cada 1 s
const TICK_MS: f64 = 33.0;
const POLL_MS: f64 = 5000.0;

/// Log de um dispositivo (as últimas 600 linhas).
#[derive(Clone, Default)]
pub struct Logs(Arc<Mutex<Vec<Value>>>);
impl Logs {
    pub fn add(&self, out: &Out, id: &str, level: &str, msg: Option<String>) {
        let mut line = json!({ "t": clock::now_ms(), "level": level });
        if let Some(m) = msg { line["msg"] = m.into(); }
        { let mut v = self.lines(); v.push(line.clone()); if v.len() > MAX_LOG_LINES { v.remove(0); } }
        out("log", json!({ "id": id, "line": line }));
    }
    fn lines(&self) -> std::sync::MutexGuard<'_, Vec<Value>> { self.0.lock().unwrap_or_else(|e| e.into_inner()) }
}

pub enum Kind { Plugin(Box<PluginRt>), Ram(Box<ram::RamRt>), Wled(Box<wled::WledRt>), Gpu(Box<gpu::GpuRt>) }
/// De onde vem o aparelho.
#[derive(Clone, Copy, PartialEq)]
enum Source { Plugin, Ram, Wled, Gpu }
pub struct Device {
    pub id: String, pub is_virtual: bool, pub status: &'static str, pub error: Option<Value>, pub enabled: Option<bool>,
    pub fresh: bool, kept_at: Option<f64>, pub logs: Logs, pub kind: Kind,
}
impl Device {
    pub fn new(id: String, is_virtual: bool, kind: Kind) -> Self { Self { id, is_virtual, status: "starting", error: None, enabled: None, fresh: false, kept_at: None, logs: Logs::default(), kind } }
    fn source(&self) -> Source { match self.kind { Kind::Plugin(_) => Source::Plugin, Kind::Ram(_) => Source::Ram, Kind::Wled(_) => Source::Wled, Kind::Gpu(_) => Source::Gpu } }
    fn provider(&self) -> &'static str { match self.source() { Source::Plugin => "plugin", Source::Ram => "ram", Source::Wled => "wled", Source::Gpu => "gpu" } }
}

pub enum Msg {
    Command(String, Value),
    Frames(Vec<(String, Frame)>),
    Endpoints(Result<Vec<hid::Endpoint>, String>),
    Rendered(String, u64, plugin::host::Rendered),
    Ram(u64, crate::smbus::protocol::Event),
    Wled(u64, Result<(), String>),
    Gpu(u64, gpu::amd::Event),
    Quit,
}
/// Lado do app: manda comandos e quadros.
#[derive(Clone)]
pub struct Engine(Sender<Msg>);
impl Engine {
    /// `locales`: pasta dos textos. `api`: acesso ao USB (None = sem USB).
    pub fn start(locales: PathBuf, api: Option<Arc<dyn hid::Api>>, out: Out) -> Self { Self::start_with(locales, api, gpu::Libs::default(), out) }
    pub fn start_with(locales: PathBuf, api: Option<Arc<dyn hid::Api>>, libs: gpu::Libs, out: Out) -> Self {
        let (tx, rx) = channel();
        let me = tx.clone();
        std::thread::Builder::new().name("Alado motor".into()).stack_size(16 << 20).spawn(move || { let _fell = Fell(out.clone()); Core::new(locales, api, libs, out, me).run(rx) }).expect("thread do motor");
        Self(tx)
    }
    pub fn send(&self, kind: &str, payload: Value) { let _ = self.0.send(Msg::Command(kind.into(), payload)); }
    pub fn frames(&self, f: Vec<(String, Frame)>) { let _ = self.0.send(Msg::Frames(f)); }
    pub fn quit(&self) { let _ = self.0.send(Msg::Quit); }
}

/// A thread do motor caiu: o app recebe 'crashed' e começa outra.
struct Fell(Out);
impl Drop for Fell { fn drop(&mut self) { if std::thread::panicking() { (self.0)("crashed", json!({})); } } }

pub struct Core {
    tx: Sender<Msg>, out: Out, locales: PathBuf, i18n: I18n, t0: Instant,
    devices: Vec<Device>, settings: Map<String, Value>, system: Arc<Value>, cache_path: Option<PathBuf>, shutdown_log: Option<PathBuf>,
    frames: HashMap<String, Arc<Frame>>, loops: bool, next_tick: f64, next_poll: f64, frames_at: Option<f64>, plugin: plugin::State, ram: ram::State, wled: wled::State, gpu: gpu::State,
}
impl Core {
    fn new(locales: PathBuf, api: Option<Arc<dyn hid::Api>>, libs: gpu::Libs, out: Out, tx: Sender<Msg>) -> Self {
        Self { i18n: I18n::new(&locales, i18n::DEFAULT_LANG), locales, tx, out, t0: Instant::now(), devices: vec![], settings: Map::new(), system: Arc::new(json!({})), cache_path: None, shutdown_log: None,
            frames: HashMap::new(), loops: false, next_tick: 0.0, next_poll: 0.0, frames_at: None, plugin: plugin::State::new(api), ram: ram::State::new(), wled: Default::default(), gpu: gpu::State::new(libs) }
    }
    /// Relógio do processo, não do Windows: a hora acertada para trás congelaria os LEDs até alcançá-la.
    fn now(&self) -> f64 { self.t0.elapsed().as_secs_f64() * 1000.0 }
    fn send(&self, kind: &str, v: Value) { (self.out)(kind, v) }
    fn error_text(&self, key: &str, error: &str) -> String { self.i18n.tv(key, json!({ "error": error }).as_object()) }
    /// Id repetida: o novo toma o lugar do antigo na lista.
    fn put(&mut self, d: Device) { match self.index(&d.id) { Some(i) => self.devices[i] = d, None => self.devices.push(d) } }
    fn index(&self, id: &str) -> Option<usize> { self.devices.iter().position(|d| d.id == id) }
    fn setting(&self, id: &str, key: &str) -> Option<&Value> { self.settings.get(id)?.get(key) }
    fn is_enabled(&self, id: &str) -> bool { self.setting(id, "enabled") != Some(&Value::Bool(false)) }

    fn run(mut self, rx: Receiver<Msg>) {
        loop {
            let first = match self.wait() {
                Some(ms) => match rx.recv_timeout(Duration::from_secs_f64(ms / 1000.0)) { Ok(m) => Some(m), Err(RecvTimeoutError::Timeout) => None, Err(_) => return },
                None => match rx.recv() { Ok(m) => Some(m), Err(_) => return },
            };
            // o que já chegou entra junto; o desenho vem uma vez só, depois
            let mut render = false;
            for m in first.into_iter().chain(rx.try_iter()) { if matches!(m, Msg::Quit) { return; } render |= self.handle(m); }
            let now = self.now();
            self.plugin_pulses(now);
            if now >= self.gpu_retry_at() { self.gpu_detect(); }
            if self.loops && now >= self.next_tick { render = true; self.next_tick = now + TICK_MS - (now - self.next_tick) % TICK_MS; }
            if render { let now = self.now(); self.plugin_render(now); if now >= self.ram_from() { self.ram_render(now); self.frames_at.get_or_insert(now); } }
            if render || self.loops { let now = self.now(); self.wled_render(now); self.gpu_render(now); }
            if self.loops && now >= self.next_poll { self.next_poll = now + POLL_MS; self.plugin_poll(); self.ram_connect(); }
        }
    }
    /// Quanto dormir (ms). O tique de 33 ms é a rede de segurança: parado, sem nada para enviar, o motor não acorda por ele.
    fn wait(&self) -> Option<f64> {
        let mut at = self.plugin_next_pulse().unwrap_or(f64::INFINITY).min(self.gpu_retry_at());
        if self.loops { at = at.min(self.next_poll).min(self.wled_next()).min(self.gpu_next()); if self.ram_waiting() { at = at.min(self.next_tick.max(self.ram_from())); } if self.plugin_waiting() { at = at.min(self.next_tick); } }
        at.is_finite().then(|| (at - self.now()).max(0.0))
    }
    /// Memórias: com quadros chegando, são eles que marcam o ritmo. O tique no meio mandaria uma cor já velha e a nova ficaria
    /// de fora; ele só assume depois de 40 ms sem quadro (None: chegou um agora).
    fn ram_from(&self) -> f64 { self.frames_at.map_or(0.0, |t| t + 40.0) }
    /// true se há o que desenhar.
    fn handle(&mut self, m: Msg) -> bool {
        match m {
            #[cfg(feature = "queda")]
            Msg::Command(k, _) if k == "queda" => panic!("queda de teste"),
            Msg::Frames(list) => {
                let now = self.now();
                self.frames_at = None;
                for (id, f) in list {
                    let changed = self.frames.get(&id).is_none_or(|old| **old != f);
                    // só o que mudou vai de novo ao hardware; parado, ainda é reenviado ~1×/s (há aparelho que volta ao padrão sozinho)
                    if let Some(d) = self.devices.iter_mut().find(|d| d.id == id) {
                        if changed || now - d.kept_at.unwrap_or(0.0) >= KEEP_ALIVE_MS { d.fresh = true; d.kept_at = Some(now); }
                    }
                    if changed { self.frames.insert(id, Arc::new(f)); } // inclusive de quem ainda está iniciando
                }
                true
            }
            Msg::Endpoints(r) => { self.plugin_endpoints(r); false }
            Msg::Rendered(id, serial, r) => { self.plugin_rendered(&id, serial, r); self.devices.iter().any(|d| d.id == id && d.fresh) } // chegou cor nova enquanto escrevia: vai agora
            Msg::Ram(serial, e) => { self.ram_event(serial, e); true }
            Msg::Wled(serial, r) => { self.wled_sent(serial, r); false }
            Msg::Gpu(serial, e) => { self.gpu_event(serial, e); false }
            Msg::Command(kind, p) => { self.command(&kind, p); false }
            Msg::Quit => false,
        }
    }
    fn command(&mut self, kind: &str, p: Value) {
        let id = p["id"].as_str().unwrap_or_default().to_string();
        match kind {
            "init" => {
                let path = |k: &str| p[k].as_str().filter(|s| !s.is_empty()).map(PathBuf::from);
                self.settings = p["deviceSettings"].as_object().cloned().unwrap_or_default();
                self.system = Arc::new(if p["systemInfo"].is_object() { p["systemInfo"].clone() } else { json!({}) });
                self.cache_path = path("cachePath");
                self.shutdown_log = path("shutdownLog");
                self.ram_announce();
                self.configure(&p);
                self.gpu_detect();
                self.start_loops();
            }
            "config" => self.configure(&p),
            "settings" => { match p.get("settings") { Some(v) => self.settings.insert(id, v.clone()), None => self.settings.shift_remove(&id) }; }
            "usbChanged" => self.plugin_look(),
            "rescan" => { self.plugin_rescan(); self.ram_connect(); self.gpu_detect(); }
            "resume" => { self.plugin_rescan(); self.ram_connect(); self.gpu_detect(); self.start_loops(); } // o 'shutdown' da suspensão parou os laços e fechou as conexões
            "ramRedetect" => self.ram_redetect(),
            "hardwareSave" => {
                let (out, id) = (self.out.clone(), p["id"].clone());
                self.save(p["id"].as_str().unwrap_or_default(), p["mode"].as_str(), move |mut r| {
                    let mut v = json!({ "id": id });
                    v.as_object_mut().unwrap().append(r.as_object_mut().unwrap());
                    out("hardwareSaveResult", v);
                });
            }
            "setEnabled" => self.with_device(&id, |c, i| { 
                let on = js::truthy(p.get("enabled"));
                let source = c.devices[i].source();
                if source == Source::Plugin { return c.plugin_set_enabled(i, on); }
                (c.devices[i].enabled, c.devices[i].status) = (Some(on), if on { "running" } else { "disabled" });
                match source { Source::Ram => c.ram_forget(i), Source::Gpu => c.gpu_set_enabled(i), _ => {} }
            }),
            "setParam" => self.with_device(&id, |c, i| { let (n, v) = (p["name"].as_str().unwrap_or_default(), p.get("value")); match c.devices[i].source() { Source::Plugin => c.plugin_set_param(i, n, v), Source::Ram => c.ram_set_param(i, n, v), _ => {} } }),
            "pulse" => self.with_device(&id, |c, i| if c.is_plugin(i) { c.plugin_pulse(i, p["channel"].as_str().filter(|s| !s.is_empty()), js::to_number(p.get("ms"))) }),
            "reload" => self.with_device(&id, |c, i| match c.devices[i].source() { Source::Plugin => c.plugin_reload(i), Source::Ram => c.ram_redetect(), Source::Wled => c.wled_apply(), Source::Gpu => c.gpu_detect() }),
            "getLogs" => { let lines = self.index(&id).map_or(json!([]), |i| Value::Array(self.devices[i].logs.lines().clone())); self.send("logs", json!({ "id": id, "lines": lines })); }
            "clearLogs" => if let Some(i) = self.index(&id) { self.devices[i].logs.lines().clear(); },
            "shutdown" => {
                let suspending = js::truthy(p.get("suspending"));
                self.loops = false;
                self.plugin_shutdown(suspending);
                self.ram_shutdown();
                self.write_shutdown_log(suspending);
                self.send("stopped", json!({}));
            }
            _ => crate::error!("[engine] motor: comando desconhecido {kind}"),
        }
    }
    fn start_loops(&mut self) { self.loops = true; self.next_tick = self.now() + TICK_MS; self.next_poll = self.now() + POLL_MS; }
    fn configure(&mut self, p: &Value) {
        if let Some(l) = p["language"].as_str().filter(|l| !l.is_empty() && *l != self.i18n.lang) { self.i18n = I18n::new(&self.locales, l); self.ram_relabel(); self.wled_relabel(); self.gpu_relabel(); self.push_devices(); }
        self.plugin_configure(p);
        self.ram_configure(p);
        self.wled_configure(p);
        self.gpu_configure(p);
    }
    /// Comando para um dispositivo: aplica, pede um quadro novo e publica como ele ficou.
    fn with_device(&mut self, id: &str, f: impl FnOnce(&mut Self, usize)) {
        let Some(i) = self.index(id) else { return };
        f(self, i);
        // recarregar pode ter tirado o dispositivo
        let Some(i) = self.index(id) else { self.push_devices(); return };
        self.devices[i].fresh = true;
        if self.is_plugin(i) { self.plugin_delivered(i); }
        self.publish(i);
    }
    fn is_plugin(&self, i: usize) -> bool { self.devices[i].source() == Source::Plugin }
    fn fields(&self, i: usize) -> Vec<(&'static str, Value)> { match self.devices[i].source() { Source::Plugin => self.plugin_publish(i), Source::Ram => self.ram_publish(i), Source::Wled => self.wled_publish(i), Source::Gpu => self.gpu_publish(i) } }
    fn public(&mut self, i: usize) -> Value {
        let p = self.fields(i);
        self.public_from(i, p)
    }
    fn public_from(&self, i: usize, p: Vec<(&'static str, Value)>) -> Value {
        let d = &self.devices[i];
        let mut v = json!({ "id": d.id, "status": d.status });
        if let Some(e) = &d.error { v["error"] = e.clone(); }
        v["virtual"] = d.is_virtual.into();
        v["provider"] = d.provider().into();
        for (k, x) in p { v[k] = x; }
        v
    }
    fn publish(&mut self, i: usize) { let v = self.public(i); self.send("device", v); }
    fn push_devices(&mut self) { let v = (0..self.devices.len()).map(|i| self.public(i)).collect(); self.send("devices", Value::Array(v)); }
    fn log(&self, i: usize, level: &str, msg: &str) { let d = &self.devices[i]; d.logs.add(&self.out, &d.id, level, Some(msg.into())); }

    /// "Salvar no dispositivo": só onde o hardware tem memória própria e o protocolo é conhecido; nunca simulado.
    fn save(&mut self, id: &str, mode: Option<&str>, done: impl FnOnce(Value) + Send + 'static) {
        let bad = |c: &Self, k: &str| json!({ "ok": false, "error": c.i18n.t(k) });
        let Some(i) = self.index(id) else { return done(bad(self, "engine.saveNoDevice")) };
        let cap = self.fields(i).into_iter().find(|x| x.0 == "hardwareSave").map(|x| x.1).unwrap_or_default();
        if cap["supported"] != true { return done(bad(self, "engine.saveUnsupported")); }
        let modes = cap["modes"].as_array().cloned().unwrap_or_default();
        let mode = mode.filter(|m| modes.iter().any(|x| x == m)).or(modes.first().and_then(Value::as_str)).unwrap_or_default().to_string();
        let r = match self.devices[i].source() { Source::Wled => return self.wled_save(i, &mode, done), Source::Gpu => self.gpu_save(i), _ => self.plugin_save(i, &mode) };
        done(match r {
            Ok((detail, params)) => {
                // o plugin mudou parâmetros ao gravar (ex.: "Ao fechar o app" → "Gravado no dispositivo"): o app guarda
                if js::truthy(params.as_ref()) { self.send("deviceParams", json!({ "id": id, "params": params })); }
                json!({ "ok": true, "detail": detail })
            }
            Err(e) => json!({ "ok": false, "detail": "", "error": e }),
        });
    }
    /// Últimos logs de cada dispositivo em disco: depois que o app fecha, é o único jeito de ver o que o Shutdown fez.
    fn write_shutdown_log(&self, suspending: bool) {
        let Some(file) = &self.shutdown_log else { return };
        let mut out = vec![format!("=== {} · {} ===", clock::iso(clock::now_ms()), if suspending { "suspensão" } else { "fechando o app" })];
        for d in &self.devices {
            let lines = d.logs.lines();
            if lines.is_empty() { continue; }
            out.push(format!("--- {}", d.id));
            for l in &lines[lines.len().saturating_sub(40)..] { out.push(format!("[{}] {}: {}", clock::iso(l["t"].as_u64().unwrap_or(0)), js::to_str(&l["level"]), l.get("msg").map_or("undefined".into(), js::to_str))); }
        }
        if let Err(e) = std::fs::write(file, out.join("\n")) { crate::error!("[engine] shutdown-log: {e}"); }
    }
}
