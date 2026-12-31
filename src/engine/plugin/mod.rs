//! Fonte "plugin": aparelhos USB (e virtuais) controlados por plugins no formato JS.
pub mod host;
pub mod io;
use super::{hid::{Api, Endpoint}, Core, Device, Kind, Logs, Msg};
use crate::base::{files, js};
use host::{Failure, Host, Memory, Rendered, Setup, Snapshot};
use serde_json::{json, Map, Value};
use std::{collections::HashSet, sync::{atomic::{AtomicBool, Ordering}, mpsc::{channel, sync_channel, Receiver, RecvTimeoutError, Sender}, Arc, Mutex}, time::UNIX_EPOCH};

const RETRY_MS: [f64; 6] = [3000.0, 10000.0, 30000.0, 60000.0, 60000.0, 60000.0];
const STABLE_MS: f64 = 60000.0; // funcionou por este tempo: a falha seguinte é outra, com a contagem do zero
const CHECK_EVERY_MS: f64 = 60000.0; // cobre só um aviso perdido do Windows

type Job = Box<dyn FnOnce(&mut Host) + Send>;
/// Thread de um aparelho: roda o plugin e escreve no USB sem travar os outros.
struct Worker { jobs: Sender<Job>, busy: Arc<AtomicBool> }
impl Worker {
    fn new(make: impl FnOnce() -> Host + Send + 'static, id: &str) -> Self {
        let (jobs, rx) = channel::<Job>();
        std::thread::Builder::new().name(format!("Alado {id}")).stack_size(8 << 20).spawn(move || {
            let mut h = make();
            loop {
                let job = match h.next_timer() {
                    Some(t) => match rx.recv_timeout(t) { Ok(j) => j, Err(RecvTimeoutError::Timeout) => { h.run_timers(); continue; } Err(_) => break },
                    None => match rx.recv() { Ok(j) => j, Err(_) => break },
                };
                job(&mut h);
            }
            h.close();
        }).expect("thread do aparelho");
        Self { jobs, busy: Arc::new(AtomicBool::new(false)) }
    }
    fn begin<T: Send + 'static>(&self, f: impl FnOnce(&mut Host) -> T + Send + 'static) -> Receiver<T> {
        let (tx, rx) = sync_channel(1);
        let _ = self.jobs.send(Box::new(move |h| { let _ = tx.send(f(h)); }));
        rx
    }
    /// Faz na thread do aparelho e espera. None se ela caiu.
    fn ask<T: Send + 'static>(&self, f: impl FnOnce(&mut Host) -> T + Send + 'static) -> Option<T> { self.begin(f).recv().ok() }
}
type Started = Receiver<(Logs, Result<(), Failure>)>;

pub struct PluginRt {
    meta: Value, endpoint: Value, endpoints: Vec<Endpoint>, worker: Worker,
    serial: u64, // conexão atual: resposta de uma anterior não vale
    tries: usize, started_at: Option<f64>, retry_at: f64, error_count: u32, last_render: Option<f64>, rate: f64, has_script: bool,
    pulsing: bool, pulse_until: Option<f64>,
}
pub struct State {
    api: Option<Arc<dyn Api>>, folders: Vec<String>, virtuals: bool, catalog: Vec<Value>, last_scan: String, memory: Option<Arc<Mutex<Memory>>>,
    polling: bool, again: bool, down: bool, checked_at: f64, serial: u64,
}
impl State { pub fn new(api: Option<Arc<dyn Api>>) -> Self { Self { api, folders: vec![], virtuals: false, catalog: vec![], last_scan: String::new(), memory: None, polling: false, again: false, down: false, checked_at: 0.0, serial: 0 } } }

/// Trecho de id de dispositivo. As ids viram caminhos das configurações, que usam "." como separador.
pub fn safe_id(s: &str) -> String { s.chars().map(|c| if c == '.' || c.is_whitespace() || c == '\u{feff}' { '_' } else { c }).collect() }

pub fn walk_plugins(dir: &str, depth: u32, out: &mut Vec<String>) {
    if depth > 4 { return; }
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    for e in entries.flatten() {
        let (name, p) = (e.file_name().to_string_lossy().into_owned(), host::normalize(&format!("{dir}\\{}", e.file_name().to_string_lossy())));
        let low = name.to_ascii_lowercase();
        if e.file_type().is_ok_and(|t| t.is_dir()) { walk_plugins(&p, depth + 1, out); }
        else if low.ends_with(".js") && !low.ends_with("_protocol.js") && !low.ends_with(".test.js") { out.push(p); }
    }
}
/// `arquivo|tamanho|data`, com a data como o Node a escreve (mtimeMs).
fn cache_key(file: &str) -> Option<String> {
    let m = std::fs::metadata(file).ok()?;
    let d = m.modified().ok()?.duration_since(UNIX_EPOCH).ok()?;
    Some(format!("{file}|{}|{}", m.len(), js::num_str(d.as_secs() as f64 * 1000.0 + f64::from(d.subsec_nanos()) / 1e6)))
}
fn numbers(v: &Value) -> Vec<f64> { match v { Value::Array(a) => a.iter().map(|x| js::to_number(Some(x))).collect(), v => vec![js::to_number(Some(v))] } }
/// Interfaces por dispositivo físico (VID:PID:serial).
pub fn group(eps: &[Endpoint]) -> Vec<(String, Vec<Endpoint>)> {
    let mut out: Vec<(String, Vec<Endpoint>)> = vec![];
    for e in eps {
        let g = format!("{:04x}:{:04x}:{}", e.vendor_id, e.product_id, safe_id(if e.serial.is_empty() { "x" } else { &e.serial }));
        match out.iter_mut().find(|x| x.0 == g) { Some(x) => x.1.push(e.clone()), None => out.push((g, vec![e.clone()])) }
    }
    out
}

impl Core {
    fn prt(&mut self, i: usize) -> &mut PluginRt { let Kind::Plugin(p) = &mut self.devices[i].kind else { unreachable!() }; p }
    fn plugins(&self) -> Vec<usize> { (0..self.devices.len()).filter(|i| self.is_plugin(*i)).collect() }
    fn p(&self, i: usize) -> &PluginRt { let Kind::Plugin(p) = &self.devices[i].kind else { unreachable!() }; p }

    fn build_catalog(&mut self) {
        let hid = self.plugin.api.is_some();
        self.send("catalog", json!({ "loading": true, "errors": [], "hidAvailable": hid }));
        let cache: Map<String, Value> = self.cache_path.as_deref().and_then(|f| files::read_text(f).ok()).and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default();
        let (mut list, mut errors, mut seen, mut next) = (vec![], vec![], HashSet::new(), Map::new());
        for folder in &self.plugin.folders {
            let mut found = vec![];
            walk_plugins(folder, 0, &mut found);
            for file in found {
                let base = files::base_name(&file).to_lowercase(); // mesmo plugin em duas pastas: vale a primeira
                if seen.contains(&base) { continue; }
                let Some(key) = cache_key(&file) else { continue };
                let meta = match cache.get(&key).filter(|v| js::truthy(Some(v))) {
                    Some(m) => m.clone(),
                    None => match host::probe(&file, &self.system) {
                        Ok(Some(m)) => m,
                        Ok(None) => json!({ "skip": true }),
                        Err(e) => { errors.push(json!({ "file": file, "error": e })); continue; }
                    },
                };
                next.insert(key, meta.clone());
                if !js::truthy(meta.get("skip")) && (meta["type"] == "hid" || meta["type"] == "virtual") { list.push(meta); seen.insert(base); }
            }
        }
        if let Some(f) = &self.cache_path {
            let (a, b) = (js::stringify(&Value::Object(next), 0), js::stringify(&Value::Object(cache), 0));
            if a != b { if let Err(e) = std::fs::write(f, a) { crate::error!("[engine] plugin-cache: {e}"); } }
        }
        self.plugin.catalog = list;
        errors.truncate(50);
        self.send("catalog", json!({ "loading": false, "errors": errors, "hidAvailable": hid }));
    }

    /// Dispositivo em erro: tenta de novo sozinho, cada vez mais espaçado.
    fn broke(&mut self, i: usize, message: String) {
        let now = self.now();
        let p = self.prt(i);
        if p.started_at.is_some_and(|s| now - s > STABLE_MS) { p.tries = 0; }
        p.started_at = None;
        p.retry_at = RETRY_MS.get(p.tries).map_or(f64::INFINITY, |w| now + w);
        self.devices[i].status = "error";
        self.devices[i].error = Some(message.into());
    }
    pub(super) fn plugin_poll(&mut self) {
        for i in self.plugins() {
            if self.devices[i].status != "error" || self.devices[i].enabled == Some(false) || self.now() < self.p(i).retry_at { continue; }
            self.prt(i).tries += 1;
            self.start(i);
            self.devices[i].fresh = true;
            self.publish(i);
        }
        if self.now() - self.plugin.checked_at >= CHECK_EVERY_MS { self.plugin_look(); }
    }

    /// Começa a ligar o aparelho na thread dele, sempre com conexão nova (a antiga pode ser de antes de ele ser tirado e recolocado).
    fn begin_start(&mut self, i: usize) -> Option<Started> {
        let on = self.devices[i].enabled.unwrap_or_else(|| self.is_enabled(&self.devices[i].id)); // dispositivo novo: vale o que está salvo
        self.devices[i].enabled = Some(on);
        if !on { self.devices[i].status = "disabled"; return None; }
        let memory = self.plugin.memory.get_or_insert_with(|| Arc::new(Mutex::new(Memory::open(self.cache_path.as_ref().map(|f| f.with_file_name("plugin-memory.json")))))).clone();
        let params = self.setting(&self.devices[i].id, "params").filter(|v| v.is_object()).cloned().unwrap_or(json!({}));
        self.plugin.serial += 1;
        let (serial, system, is_virtual) = (self.plugin.serial, self.system.clone(), self.devices[i].is_virtual);
        let p = self.prt(i);
        p.serial = serial;
        let setup = Setup { file: p.meta["file"].as_str().unwrap_or_default().into(), is_virtual, endpoint: p.endpoint.clone(), endpoints: p.endpoints.clone(), system, params, memory };
        Some(p.worker.begin(move |h| h.start(setup)))
    }
    fn end_start(&mut self, i: usize, r: Started) {
        let (logs, r) = r.recv().unwrap_or_else(|_| (Logs::default(), Err(Failure::plain("a thread do aparelho parou".into()))));
        self.devices[i].logs = logs;
        let (now, has) = (self.now(), self.p(i).worker.ask(|h| h.has_script()).unwrap_or(false));
        let p = self.prt(i);
        p.has_script = has;
        p.pulsing = false;
        p.worker.busy.store(false, Ordering::Release);
        match r {
            Ok(()) => { p.error_count = 0; p.started_at = Some(now); self.devices[i].status = "running"; self.devices[i].error = Some(Value::Null); }
            Err(e) => self.broke(i, e.message),
        }
    }
    fn start(&mut self, i: usize) { if let Some(r) = self.begin_start(i) { self.end_start(i, r); } }

    /// Fecha a conexão. O Shutdown do plugin é o "app fechando" (a ASUS grava o modo na placa) e uma nova busca não pode disparar isso.
    fn begin_stop(&mut self, i: usize, suspending: bool, rescan: bool) -> Receiver<()> {
        let run = self.devices[i].status == "running" && !rescan;
        self.devices[i].status = if self.devices[i].enabled == Some(false) { "disabled" } else { "stopped" };
        self.plugin.serial += 1;
        let serial = self.plugin.serial;
        let p = self.prt(i);
        p.serial = serial;
        p.worker.begin(move |h| { if run { h.shutdown(suspending); } h.close(); })
    }
    fn stop(&mut self, i: usize) { let _ = self.begin_stop(i, false, false).recv(); }
    fn stop_all(&mut self, suspending: bool, rescan: bool) {
        let all: Vec<_> = self.plugins().into_iter().map(|i| self.begin_stop(i, suspending, rescan)).collect(); // cada um na sua thread
        for r in all { let _ = r.recv(); }
    }

    /// Condições para um quadro: o anterior já saiu, passou o intervalo mínimo e há cor nova (ou piscada).
    fn wants(&self, i: usize) -> bool {
        let (d, p) = (&self.devices[i], self.p(i));
        d.status == "running" && p.has_script && !p.worker.busy.load(Ordering::Acquire) && (p.last_render.is_none() || d.fresh || p.pulsing)
    }
    pub(super) fn plugin_waiting(&self) -> bool { self.plugins().into_iter().any(|i| self.wants(i)) }
    pub(super) fn plugin_render(&mut self, now: f64) {
        for i in self.plugins() {
            if !self.wants(i) { continue; }
            // com conexão própria quem limita o ritmo é o hardware; nos virtuais vale o ritmo do plugin
            let gap = if self.devices[i].is_virtual { 1000.0 / self.p(i).rate - 2.0 } else { 8.0 };
            if self.p(i).last_render.is_some_and(|l| now - l < gap) { continue; }
            self.devices[i].fresh = false;
            let (id, frame, tx) = (self.devices[i].id.clone(), self.frames.get(&self.devices[i].id).cloned(), self.tx.clone());
            let p = self.prt(i);
            p.last_render = Some(now);
            p.worker.busy.store(true, Ordering::Release);
            let (serial, busy) = (p.serial, p.worker.busy.clone());
            let _ = p.worker.jobs.send(Box::new(move |h| { let r = h.render(frame.as_deref()); busy.store(false, Ordering::Release); let _ = tx.send(Msg::Rendered(id, serial, r)); }));
        }
    }
    pub(super) fn plugin_rendered(&mut self, id: &str, serial: u64, r: Rendered) {
        let Some(i) = self.index(id) else { return };
        if self.p(i).serial != serial || self.devices[i].status != "running" { return; } // de antes de desligar ou reabrir
        if r.back {
            self.start(i); // sem o Shutdown: é o aparelho que reiniciou, não o app fechando
            self.log(i, "info", "HID voltou a responder: dispositivo reiniciado.");
            self.devices[i].fresh = true;
            self.publish(i);
            return;
        }
        let mut failed = false;
        self.prt(i).rate = r.rate;
        match r.error {
            None => self.prt(i).error_count = 0,
            Some(e) => {
                self.prt(i).error_count += 1;
                let n = self.p(i).error_count;
                if n < 4 { self.log(i, "error", &format!("Render: {e}")); }
                if n > 60 { let m = self.error_text("engine.renderFailed", &e); self.broke(i, m); failed = true; }
            }
        }
        if r.failures > 200 { let m = self.i18n.t("engine.hidNoAnswer"); self.broke(i, m); failed = true; }
        if let Some(s) = r.changed { let v = self.public_with(i, s); self.send("device", v); }
        if failed { self.push_devices(); }
    }
    fn public_with(&mut self, i: usize, s: Snapshot) -> Value { self.public_from(i, fields(self.p(i), s)) }

    fn list_hid(&mut self) -> Vec<Endpoint> {
        let Some(api) = self.plugin.api.clone() else { return vec![] };
        api.list().unwrap_or_else(|e| { let m = self.error_text("engine.hidListFailed", &e); self.send("error", m.into()); vec![] })
    }
    fn scan(&mut self, force: bool, eps: Vec<Endpoint>) {
        self.plugin.down = false;
        let mut paths: Vec<&str> = eps.iter().map(|e| e.path.as_str()).collect();
        paths.sort_unstable();
        let key = format!("{}|v{}|{}", paths.join("|"), self.plugin.virtuals, self.plugin.catalog.len());
        if !force && key == self.plugin.last_scan { return; }
        self.plugin.last_scan = key;
        let (mut seen, mut starting) = (HashSet::new(), vec![]);
        for (gid, eps) in group(&eps) {
            let (vid, pid) = (f64::from(eps[0].vendor_id), f64::from(eps[0].product_id));
            let candidates: Vec<Value> = self.plugin.catalog.iter().filter(|m| m["type"] == "hid" && numbers(&m["vendorId"]).contains(&vid) && numbers(&m["productIds"]).contains(&pid)).cloned().collect();
            for meta in &candidates {
                let file = meta["file"].as_str().unwrap_or_default();
                // o sufixo só existe quando há mais de um candidato: mudar isso trocaria as ids salvas
                let id = if candidates.len() > 1 { format!("{gid}:{}", safe_id(files::base_name(file).trim_end_matches(".js"))) } else { gid.clone() };
                if self.index(&id).is_some() { seen.insert(id); break; }
                let chosen = match host::choose(file, &eps, &self.system) {
                    Ok(Some(c)) => c, Ok(None) => continue,
                    Err(e) => { crate::error!("[engine] Validate ({}): {e}", files::base_name(file)); continue; }
                };
                seen.insert(id.clone());
                starting.push(self.add(id, meta.clone(), eps[chosen].json(), eps.clone(), false));
                break; // um plugin por dispositivo físico
            }
        }
        if self.plugin.virtuals {
            for meta in self.plugin.catalog.clone().into_iter().filter(|m| m["type"] == "virtual") {
                let id = format!("virtual:{}", safe_id(&files::base_name(meta["file"].as_str().unwrap_or_default()).to_lowercase().trim_end_matches(".js")));
                seen.insert(id.clone());
                if self.index(&id).is_some() { continue; }
                starting.push(self.add(id, meta, json!({ "vendor_id": 0, "product_id": 0, "interface": -1, "product": "Virtual" }), vec![], true));
            }
        }
        for (id, r) in starting { if let (Some(i), Some(r)) = (self.index(&id), r) { self.end_start(i, r); } } // iniciam juntos
        for i in self.plugins().into_iter().rev() { if !seen.contains(&self.devices[i].id) { self.stop(i); self.devices.remove(i); } }
        self.push_devices();
    }
    fn add(&mut self, id: String, meta: Value, endpoint: Value, endpoints: Vec<Endpoint>, is_virtual: bool) -> (String, Option<Started>) {
        let (api, out, name) = (self.plugin.api.clone(), self.out.clone(), id.clone());
        let logs = Logs::default();
        let l = logs.clone();
        let worker = Worker::new(move || Host::new(name, api.unwrap_or_else(|| Arc::new(NoUsb)), out, l), &id);
        let rt = PluginRt { meta, endpoint, endpoints, worker, serial: 0, tries: 0, started_at: None, retry_at: 0.0, error_count: 0, last_render: None, rate: 30.0, has_script: false, pulsing: false, pulse_until: None };
        let mut d = Device::new(id.clone(), is_virtual, Kind::Plugin(Box::new(rt)));
        d.logs = logs;
        self.devices.push(d);
        let i = self.devices.len() - 1;
        (id, self.begin_start(i))
    }
    /// Busca aparelhos novos sem travar o motor: listar o USB leva ~90 ms. Uma por vez.
    pub(super) fn plugin_look(&mut self) {
        let Some(api) = self.plugin.api.clone() else { return self.scan(false, vec![]) };
        if self.plugin.polling { self.plugin.again = true; return; } // mudou no meio da busca: busca de novo no fim
        self.plugin.polling = true;
        self.plugin.checked_at = self.now();
        let tx = self.tx.clone();
        std::thread::spawn(move || { let _ = tx.send(Msg::Endpoints(api.list())); });
    }
    pub(super) fn plugin_endpoints(&mut self, r: Result<Vec<Endpoint>, String>) {
        match r {
            Ok(eps) => if !self.plugin.down { self.scan(false, eps); },
            Err(e) => { let m = self.error_text("engine.hidListFailed", &e); self.send("error", m.into()); }
        }
        self.plugin.polling = false;
        if self.plugin.again && !self.plugin.down { self.plugin.again = false; self.plugin_look(); }
    }

    pub(super) fn plugin_configure(&mut self, p: &Value) {
        let mut changed = false;
        if let Some(f) = p["pluginFolders"].as_array() { self.plugin.folders = f.iter().filter_map(|x| x.as_str().map(String::from)).collect(); self.build_catalog(); changed = true; }
        if let Some(v) = p.get("virtualDevices") { let on = js::truthy(Some(v)); changed |= self.plugin.virtuals != on; self.plugin.virtuals = on; }
        if changed { let eps = self.list_hid(); self.scan(true, eps); }
    }
    pub(super) fn plugin_rescan(&mut self) {
        self.stop_all(false, true);
        self.devices.retain(|d| !matches!(d.kind, Kind::Plugin(_)));
        self.build_catalog();
        let eps = self.list_hid();
        self.scan(true, eps);
    }
    pub(super) fn plugin_shutdown(&mut self, suspending: bool) { self.plugin.down = true; self.stop_all(suspending, false); }
    pub(super) fn plugin_publish(&self, i: usize) -> Vec<(&'static str, Value)> { let p = self.p(i); fields(p, p.worker.ask(|h| h.snapshot()).unwrap_or_default()) }

    pub(super) fn plugin_delivered(&self, i: usize) { let _ = self.p(i).worker.jobs.send(Box::new(|h| h.delivered())); }

    pub(super) fn plugin_set_enabled(&mut self, i: usize, on: bool) {
        self.prt(i).tries = 0;
        if on { self.devices[i].enabled = Some(true); self.start(i); } else { self.stop(i); self.devices[i].enabled = Some(false); self.devices[i].status = "disabled"; }
    }
    pub(super) fn plugin_reload(&mut self, i: usize) {
        self.prt(i).tries = 0;
        self.stop(i);
        self.p(i).worker.ask(|h| h.unload());
        self.prt(i).has_script = false;
        self.start(i);
        self.log(i, "info", "Plugin recarregado.");
    }
    pub(super) fn plugin_set_param(&mut self, i: usize, name: &str, value: Option<&Value>) { let (n, v) = (name.to_string(), value.cloned()); self.p(i).worker.ask(move |h| h.set_param(&n, v.as_ref())); }
    pub(super) fn plugin_pulse(&mut self, i: usize, channel: Option<&str>, ms: f64) {
        if !self.p(i).has_script { return; }
        let c = channel.map(String::from);
        let n = self.p(i).worker.ask(move |h| h.pulse(c.as_deref())).unwrap_or(0);
        let until = self.now() + if ms >= 1.0 { ms } else { 1.0 };
        let p = self.prt(i);
        p.pulsing = n > 0;
        p.pulse_until = Some(until); // uma piscada nova recomeça a contagem
    }
    pub(super) fn plugin_next_pulse(&self) -> Option<f64> { self.plugins().into_iter().filter_map(|i| self.p(i).pulse_until).reduce(f64::min) }
    pub(super) fn plugin_pulses(&mut self, now: f64) {
        for i in self.plugins() {
            if self.p(i).pulse_until.is_none_or(|t| now < t) { continue; }
            let p = self.prt(i);
            p.pulse_until = None;
            p.pulsing = false;
            let _ = p.worker.jobs.send(Box::new(|h| h.pulse_end()));
            self.devices[i].fresh = true;
        }
    }
    /// Grava no aparelho: (detalhe, parâmetros que o plugin mudou).
    pub(super) fn plugin_save(&mut self, i: usize, mode: &str) -> Result<(String, Option<Value>), String> {
        let m = mode.to_string();
        let r = self.p(i).worker.ask(move |h| h.save(&m)).unwrap_or(Err(String::new()))?;
        if r["ok"] == false { return Err(if js::truthy(r.get("error")) { js::to_str(&r["error"]) } else { self.i18n.t("engine.saveFailed") }); }
        if let Some(m) = r["params"].as_object() { for (k, v) in m { self.plugin_set_param(i, k, Some(v)); } }
        Ok((if js::truthy(r.get("detail")) { js::to_str(&r["detail"]) } else { String::new() }, r.get("params").cloned()))
    }
}
fn fields(p: &PluginRt, s: Snapshot) -> Vec<(&'static str, Value)> {
    vec![("plugin", json!({ "name": p.meta["name"], "file": p.meta["file"] })), ("endpoint", p.endpoint.clone()), ("descriptor", s.descriptor), ("hardwareSave", s.hardware_save)]
}
/// Sem acesso ao USB só existem os aparelhos virtuais.
struct NoUsb;
impl Api for NoUsb { fn list(&self) -> Result<Vec<Endpoint>, String> { Ok(vec![]) } fn open(&self, _: &str) -> Result<Box<dyn super::hid::Device>, String> { Err("USB indisponível".into()) } }
