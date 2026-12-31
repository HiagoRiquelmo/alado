//! Fonte "gpu": placas de vídeo pelas bibliotecas oficiais dos drivers.
//!   NVIDIA → API de iluminação (nvidia.rs)
//!   AMD    → I2C pela ADL (adl.rs), com os controladores dos fabricantes (amd.rs) nas placas de amdCards.json
//! Placa sem LEDs (ou fora da lista) não vira dispositivo; aparece só na mensagem "gpus" (tela Dispositivos).
pub mod adl;
pub mod amd;
pub mod nvidia;
use super::{devices::{led_names, line, Rate}, plugin::safe_id, Core, Device, Kind, Msg};
use serde_json::{json, Value};
use std::{collections::HashMap, path::{Path, PathBuf}, sync::{Arc, Mutex}, time::{Duration, Instant}};
use windows::{core::HSTRING, Win32::{Foundation::HMODULE, System::LibraryLoader::{LoadLibraryExW, LOAD_LIBRARY_FLAGS, LOAD_LIBRARY_SEARCH_SYSTEM32}}};

/// Bibliotecas dos drivers. Os testes apontam para as simuladas.
pub struct Libs { pub nvapi: PathBuf, pub adl: PathBuf }
impl Default for Libs { fn default() -> Self { Self { nvapi: "nvapi64.dll".into(), adl: "atiadlxx.dll".into() } } }
/// Só o nome: procura apenas na pasta do Windows.
fn load_library(p: &Path) -> Option<HMODULE> { unsafe { LoadLibraryExW(&HSTRING::from(p), None, if p.is_absolute() { LOAD_LIBRARY_FLAGS(0) } else { LOAD_LIBRARY_SEARCH_SYSTEM32 }).ok() } }

/// Nova busca da AMD: ao iniciar com o Windows, o driver pode ainda não ter subido ou o chip de LEDs ainda não responder.
const AMD_RETRY_S: [u32; 6] = [5, 10, 20, 40, 60, 120];
const GAP_MS: f64 = 33.0;

enum Vendor { Nvidia(nvidia::Card), Amd(Arc<amd::Controller>, i32) }
pub struct GpuRt { vendor: Vendor, desc: Value }
impl GpuRt { fn leds(&self) -> usize { match &self.vendor { Vendor::Nvidia(c) => c.zones.len(), Vendor::Amd(c, _) => c.card.leds } } }
pub struct State {
    nvidia: nvidia::Nvidia, adl: Arc<Mutex<adl::Adl>>, enabled: bool, due: Rate, sent: HashMap<String, Vec<amd::Color>>,
    controllers: HashMap<String, Arc<amd::Controller>>, // vivos entre buscas: não reinicia o chip à toa
    serial: u64, retry: usize, retry_at: Option<f64>, last_fatal: Option<Instant>,
}
impl State {
    pub fn new(l: Libs) -> Self { Self { nvidia: nvidia::Nvidia::new(l.nvapi), adl: Arc::new(Mutex::new(adl::Adl::new(l.adl))), enabled: true, due: Rate::new(GAP_MS), sent: HashMap::new(), controllers: HashMap::new(), serial: 0, retry: 0, retry_at: None, last_fatal: None } }
    fn adl(&self) -> std::sync::MutexGuard<'_, adl::Adl> { self.adl.lock().unwrap_or_else(|e| e.into_inner()) }
}

impl Core {
    fn gpus(&self) -> Vec<usize> { (0..self.devices.len()).filter(|i| matches!(self.devices[*i].kind, Kind::Gpu(_))).collect() }
    fn gpu(&self, i: usize) -> &GpuRt { let Kind::Gpu(g) = &self.devices[i].kind else { unreachable!() }; g }
    fn gpu_mut(&mut self, i: usize) -> &mut GpuRt { let Kind::Gpu(g) = &mut self.devices[i].kind else { unreachable!() }; g }
    fn gpu_leds(&self, v: &Vendor) -> Vec<String> {
        let zone = self.i18n.t("engine.gpuZone");
        match v { Vendor::Nvidia(c) => (1..=c.zones.len()).map(|n| format!("{zone} {n}")).collect(), Vendor::Amd(c, _) if c.card.leds == 1 => vec![zone], Vendor::Amd(c, _) => led_names(c.card.leds) }
    }
    /// --no-hardware: nem placas de vídeo.
    pub(super) fn gpu_configure(&mut self, p: &Value) { if let Some(v) = p.get("noHardware") { self.gpu.enabled = !crate::base::js::truthy(Some(v)); } }

    pub(super) fn gpu_detect(&mut self) {
        self.gpu.retry_at = None;
        self.devices.retain(|d| !matches!(d.kind, Kind::Gpu(_)));
        self.gpu.sent.clear();
        let (mut info, mut pending) = (vec![], false);
        if self.gpu.enabled {
            self.gpu_nvidia(&mut info);
            pending = self.gpu_amd(&mut info) || self.gpu.adl().waiting();
        }
        self.send("gpus", Value::Array(info));
        self.push_devices();
        if !pending { self.gpu.retry = 0; } else if let Some(s) = AMD_RETRY_S.get(self.gpu.retry) {
            self.gpu.retry += 1;
            crate::log!("[engine] GPU AMD: nova busca em {s} s (driver ainda subindo ou chip de LEDs sem resposta)");
            self.gpu.retry_at = Some(self.now() + f64::from(*s) * 1000.0);
        }
    }
    fn gpu_add(&mut self, id: String, vendor: Vendor, name: &str, publisher: &str) {
        let (on, leds) = (self.is_enabled(&id), self.gpu_leds(&vendor));
        let mut d = Device::new(id, false, Kind::Gpu(Box::new(GpuRt { vendor, desc: line(name, &leds, false, "gpu", publisher, 6.0) })));
        (d.enabled, d.status, d.error, d.fresh) = (Some(on), if on { "running" } else { "disabled" }, Some(Value::Null), true);
        self.put(d);
    }
    fn gpu_nvidia(&mut self, info: &mut Vec<Value>) {
        for c in self.gpu.nvidia.list() {
            info.push(json!({ "name": c.name, "vendor": "nvidia", "zones": c.zones.len(), "subsystem": format!("{:x}", c.subsystem) }));
            if !c.has_color() { continue; }
            let name = c.name.clone();
            self.gpu_add(format!("gpu:nv:{:x}:{:x}", c.subsystem, c.device), Vendor::Nvidia(c), &name, "NVIDIA");
        }
    }
    /// true: placa conhecida cujo chip de LEDs não respondeu.
    fn gpu_amd(&mut self, info: &mut Vec<Value>) -> bool {
        let (list, mut pending) = (self.gpu.adl().list(), false);
        for ad in list.into_iter().filter(|a| !a.integrated) { // vídeo do processador: não é placa nem tem LEDs
            let id = safe_id(&format!("gpu:amd:{:04x}{:04x}:{:04x}", ad.sub_vendor, ad.sub_device, ad.dev));
            let candidates = amd::candidates(ad.dev, ad.sub_vendor, ad.sub_device);
            let known = !candidates.is_empty();
            // já confirmada: nova busca não sonda o chip de novo (há sondas que escrevem)
            let mut ctl = self.gpu.controllers.get(&id).filter(|c| !c.dead()).cloned();
            if ctl.is_none() {
                let bus = adl::Bus { adl: self.gpu.adl.clone(), adapter: ad.index };
                if let Some(card) = candidates.into_iter().find_map(|mut c| c.verify(&bus).then_some(c)) {
                    crate::log!("[engine] GPU AMD: {}", card.label());
                    self.gpu.serial += 1;
                    let (tx, serial) = (self.tx.clone(), self.gpu.serial);
                    let c = Arc::new(amd::Controller::new(bus, card, serial, move |e| { let _ = tx.send(Msg::Gpu(serial, e)); }));
                    self.gpu.controllers.insert(id.clone(), c.clone());
                    ctl = Some(c);
                }
            }
            let (name, zones) = ctl.as_ref().map_or((format!("AMD Radeon ({:04x})", ad.dev), 0), |c| (c.card.name.clone(), c.card.leds));
            info.push(json!({ "name": name, "vendor": "amd", "zones": zones, "subsystem": format!("{:04x}:{:04x}", ad.sub_vendor, ad.sub_device), "known": known }));
            let Some(ctl) = ctl else {
                if known { crate::error!("[engine] GPU AMD {:04x} {:04x}:{:04x}: modelo conhecido, mas o chip de LEDs não respondeu", ad.dev, ad.sub_vendor, ad.sub_device); pending = true; }
                continue;
            };
            self.gpu_add(id, Vendor::Amd(ctl, ad.index), &name, name.split(' ').next().unwrap_or(""));
        }
        pending
    }

    pub(super) fn gpu_event(&mut self, serial: u64, e: amd::Event) {
        match e {
            amd::Event::Error(on) => if let Some(i) = self.gpus().into_iter().find(|i| matches!(&self.gpu(*i).vendor, Vendor::Amd(c, _) if c.serial == serial)) { self.gpu_error(i, on); },
            // parou de responder de vez: contexto novo da ADL e nova busca (no máximo a cada 30 s)
            amd::Event::Fatal(name) => {
                crate::error!("[engine] GPU AMD {name}: sem resposta do I2C; reabrindo a ADL");
                if self.gpu.last_fatal.is_some_and(|t| t.elapsed() < Duration::from_secs(30)) { return; }
                self.gpu.last_fatal = Some(Instant::now());
                self.gpu.controllers.clear();
                self.gpu.adl().reset();
                self.gpu.retry = 0;
                self.gpu.retry_at = Some(self.now() + 2000.0);
            }
        }
    }
    fn gpu_error(&mut self, i: usize, on: bool) {
        let e = Some(if on { self.i18n.t("engine.gpuWriteFailed").into() } else { Value::Null });
        if e != self.devices[i].error { self.devices[i].error = e; self.publish(i); }
    }
    /// Próxima busca marcada (ms).
    pub(super) fn gpu_retry_at(&self) -> f64 { self.gpu.retry_at.unwrap_or(f64::INFINITY) }
    /// Quando há algo a enviar (ms), para o motor acordar.
    pub(super) fn gpu_next(&self) -> f64 { if self.gpus().into_iter().any(|i| self.devices[i].status == "running" && self.devices[i].fresh) { self.gpu.due.next() } else { f64::INFINITY } }
    pub(super) fn gpu_render(&mut self, now: f64) {
        if self.gpu_next().is_infinite() || !self.gpu.due.due(now) { return; }
        for i in self.gpus() {
            if self.devices[i].status != "running" || !self.devices[i].fresh { continue; } // só com quadro novo (ou reenvio de 1 s)
            self.devices[i].fresh = false;
            if let Vendor::Amd(c, _) = &self.gpu(i).vendor { c.keep_alive(); } // mesmo com a cor parada: o chip pode ter reiniciado
            let (id, colors) = (self.devices[i].id.clone(), self.line_colors(i, self.gpu(i).leds()));
            if colors.is_empty() || self.gpu.sent.get(&id) == Some(&colors) { continue; }
            self.gpu.sent.insert(id.clone(), colors.clone());
            if let Vendor::Amd(c, _) = &self.gpu(i).vendor { c.set(&colors); }
            else if !self.gpu_write(i, &colors, false) { self.gpu.sent.remove(&id); } // não entrou: a mesma cor vai no próximo reenvio
        }
    }
    fn gpu_write(&mut self, i: usize, colors: &[amd::Color], persist: bool) -> bool {
        let Vendor::Nvidia(c) = &self.gpu(i).vendor else { return false };
        let handle = c.handle;
        let ok = self.gpu.nvidia.set_zones(handle, colors, persist);
        self.gpu_error(i, !ok);
        ok
    }
    pub(super) fn gpu_publish(&self, i: usize) -> Vec<(&'static str, Value)> {
        let g = self.gpu(i);
        let (product, maker, location, save) = match &g.vendor {
            // os chips têm "salvar", mas gastam a flash: não usado
            Vendor::Amd(c, adapter) => (&c.card.name, "AMD", format!("ADL {adapter} · I2C 0x{:x}", c.card.addr), json!({ "supported": false, "reason": "gpu" })),
            Vendor::Nvidia(c) => (&c.name, "NVIDIA", format!("PCI {:x} / {:x}", c.device, c.subsystem), json!({ "supported": true, "modes": ["static"] })),
        };
        vec![("plugin", json!({ "name": self.i18n.t("engine.gpuProvider"), "file": "" })), ("endpoint", json!({ "product": product, "manufacturer": maker, "location": location })), ("descriptor", g.desc.clone()), ("hardwareSave", save)]
    }
    pub(super) fn gpu_set_enabled(&mut self, i: usize) {
        let id = self.devices[i].id.clone();
        self.gpu.sent.remove(&id);
        if let Vendor::Amd(c, _) = &self.gpu(i).vendor { c.reinit(); }
    }
    /// NVIDIA: grava as cores como o padrão da placa.
    pub(super) fn gpu_save(&mut self, i: usize) -> Result<(String, Option<Value>), String> {
        let colors = self.line_colors(i, self.gpu(i).leds());
        if colors.is_empty() { return Err(self.i18n.t("engine.saveNoFrame")); } // sem cores ainda: não grava preto
        if self.gpu_write(i, &colors, true) { Ok(Default::default()) } else { Err(self.i18n.t("engine.gpuWriteFailed")) }
    }
    pub(super) fn gpu_relabel(&mut self) { for i in self.gpus() { let n = self.gpu_leds(&self.gpu(i).vendor); self.gpu_mut(i).desc["ledNames"] = n.into(); } }
}
