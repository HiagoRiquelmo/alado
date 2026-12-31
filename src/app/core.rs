//! A thread principal do app: ajustes, catálogo, biblioteca, motor e memórias, e as respostas aos pedidos da janela.
//! Tudo chega como tarefa e roda uma de cada vez, na ordem. O que pode demorar (internet, permissão do Windows, arquivo
//! grande) roda em outra thread e devolve o resultado como mais uma tarefa.
use super::{components, effects::{self, Catalog, Source}, explore::{Explore, Known}, profiles::Profiles, ram_support::{RamSupport, Sys}, wallpaper::Wall, window::{Act, Filter, MenuItem, Pick, Ui}};
use crate::{cooler::{self, Cooler}, capture::{screen::{self, Screen}, sound::{self, Sound}}, base::{b64, files, http, i18n::{self, I18n}, js, library::{self, accepts, scope_of, Library}, migrations, process, starter::Starter, store::Store, thumb, transform::Transform, winsys}, engine::{hid::Hidapi, Engine, STATE_MESSAGES, UI_COMMANDS}, smbus::protocol::paths};
use serde_json::{json, Map, Value};
use std::{collections::{BTreeMap, HashMap}, fs, path::{Path, PathBuf}, sync::{mpsc::{sync_channel, Receiver, RecvTimeoutError, Sender, SyncSender}, Arc, Mutex}, time::{Duration, Instant}};

pub type Job = Box<dyn FnOnce(&mut App) + Send>;
#[derive(Clone)]
pub struct Tx(pub Sender<Job>);
impl Tx {
    pub fn run(&self, f: impl FnOnce(&mut App) + Send + 'static) { let _ = self.0.send(Box::new(f)); }
    /// Pergunta à principal, de outra thread.
    pub fn call<T: Send + 'static>(&self, f: impl FnOnce(&mut App) -> T + Send + 'static) -> Option<T> { let (tx, rx) = sync_channel(1); self.run(move |a| { let _ = tx.send(f(a)); }); rx.recv().ok() }
}

/// Onde o app está e como foi aberto.
#[derive(Clone)]
pub struct Env { pub root: PathBuf, pub data: PathBuf, pub documents: PathBuf, pub exe: PathBuf, /** o .exe portátil que a pessoa abriu */ pub portable: Option<PathBuf>, pub hidden: bool, pub no_hw: bool, pub dev: bool, pub installed: bool }
/// Nome do app no registro e em Documentos: separado do Alado original enquanto os dois convivem.
pub const OWN_NAME: &str = "Alado Rust";
const WLED_MAX_LEDS: f64 = 4096.0;
const ACTIONS: [&str; 5] = ["next", "prev", "brightUp", "brightDown", "allOff"];
/// Outros programas de RGB (disputariam os mesmos dispositivos), com o nome como o Windows mostra.
const CONFLICTS: [(&str, &str); 7] = [("signalrgb", "SignalRgb"), ("icue", "iCUE"), ("lightingservice", "LightingService"), ("armourycrate", "ArmouryCrate"), ("openrgb", "OpenRGB"), ("ledkeeper2", "MSI Mystic Light"), ("asrpolychromergb", "ASRock Polychrome")];

/// Windows e internet de verdade para o RGB das memórias.
pub struct Real;
impl Sys for Real {
    fn fetch(&self, url: &str, accept: Option<&str>) -> Result<(u16, Vec<u8>), String> { http::get(url, accept, 256 << 20, Duration::from_secs(300)).map(|r| (r.status, r.body)) }
}
type Reply = Result<Value, String>;
pub type Timed = Box<dyn FnOnce(&mut App) + Send>;
/// O que o Descobrir precisa saber do catálogo, para consultar de outra thread.
struct View { files: Vec<(String, String)>, dir: PathBuf }
impl Known for View {
    fn effect_id(&self, file: &str) -> Option<String> { self.files.iter().find(|f| files::same_path(&f.0, file)).map(|f| f.1.clone()) }
    fn thumb(&self, id: &str) -> Option<String> { let f = self.dir.join(effects::sha1_hex(id.as_bytes()) + ".png"); f.exists().then(|| files::file_url(&f)) }
}

pub struct App {
    pub env: Env, pub tx: Tx, pub ui: Ui, pub store: Store, pub i18n: I18n, locales: PathBuf, user: UserDirs, catalog: Catalog, fresh_catalog: bool, explore: Arc<Explore>, pub ram: Arc<RamSupport>, pub library: Library, pub wall: Wall, starter: Starter,
    engine: Arc<Mutex<Option<Engine>>>, cache: Vec<(String, Value)>, engine_fails: u32, engine_at: Instant, stopped: Option<Timed>, system: Value,
    timers: BTreeMap<(Instant, u64), Timed>, next_timer: u64, tray: (bool, bool, f64), pub shortcuts: Value, pub profiles: Profiles, usb: Vec<u64>, dropped: HashMap<String, String>,
    screen: Option<(u64, Screen)>, screen_no: u64, screen_asked: Vec<(u64, u64)>, excluded: bool, sound: Option<Sound>, sound_no: u64,
    cooler: Option<Cooler>, quitting: bool, featured_picked: bool, login: Option<bool>, started: Instant, done: bool,
}
struct UserDirs { base: PathBuf, effects: PathBuf, plugins: PathBuf, components: PathBuf }
fn user_dirs(env: &Env) -> UserDirs {
    let make = |base: PathBuf| -> std::io::Result<UserDirs> {
        let d = UserDirs { effects: base.join("Effects"), plugins: base.join("Plugins"), components: base.join("Components"), base };
        for p in [&d.base, &d.effects, &d.plugins, &d.components] { fs::create_dir_all(p)?; }
        Ok(d)
    };
    // Documentos protegida (Acesso controlado a pastas) ou numa unidade que não está ligada: o app abre assim mesmo
    make(env.documents.join(if env.dev { "Alado" } else { OWN_NAME })).or_else(|e| { crate::error!("Pasta Documentos indisponível, usando a pasta de dados: {e}"); make(env.data.join("Documentos")) }).unwrap_or_else(|_| { let b = env.data.join("Documentos"); UserDirs { effects: b.join("Effects"), plugins: b.join("Plugins"), components: b.join("Components"), base: b } })
}
pub fn system_info() -> Value {
    let v = |k: &str, n: &str| winsys::machine_value(k, n).filter(|s| !s.is_empty());
    let bios = "HARDWARE\\DESCRIPTION\\System\\BIOS";
    json!({ "motherboard": v(bios, "BaseBoardProduct").unwrap_or("Unknown".into()), "manufacturer": v(bios, "BaseBoardManufacturer").unwrap_or("Unknown".into()), "cpu": v("HARDWARE\\DESCRIPTION\\System\\CentralProcessor\\0", "ProcessorNameString").unwrap_or_default() })
}
pub fn uptime_ms() -> f64 { unsafe { windows::Win32::System::SystemInformation::GetTickCount64() as f64 } }
fn hold<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> { m.lock().unwrap_or_else(|e| e.into_inner()) }
fn strings(v: Option<Value>) -> Vec<String> { v.as_ref().and_then(Value::as_array).map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect()).unwrap_or_default() }
fn dedup(v: Vec<String>) -> Vec<String> { let mut o: Vec<String> = vec![]; for s in v { if !o.contains(&s) { o.push(s); } } o }
fn text(v: &Value) -> String { v.as_str().unwrap_or("").into() }
fn has(v: &Value, k: &str) -> bool { v.get(k).is_some() }
fn random(n: usize) -> usize { let mut b = [0u8; 4]; let _ = unsafe { windows::Win32::Security::Cryptography::BCryptGenRandom(None, &mut b, windows::Win32::Security::Cryptography::BCRYPT_USE_SYSTEM_PREFERRED_RNG) }; u32::from_ne_bytes(b) as usize % n.max(1) }
/// Junta os campos de dois objetos ({ ...a, ...b }).
fn join(a: Value, b: Value) -> Value { let (Value::Object(mut a), Value::Object(b)) = (a, b) else { return Value::Null }; a.extend(b); Value::Object(a) }

/// Monta tudo e atende as tarefas até o app sair. Roda na thread principal do app (não na da janela).
pub fn serve(env: Env, store: Store, ui: Ui, tx: Tx, rx: &Receiver<Job>, engine: Arc<Mutex<Option<Engine>>>, started: Instant) {
    // pastas extras que não existem mais (programa desinstalado) saem da lista
    for k in ["pluginFolders", "componentFolders", "effectFolders"] {
        let list = strings(store.get(k));
        let ok: Vec<String> = list.iter().filter(|f| Path::new(f).exists()).cloned().collect();
        if ok.len() != list.len() { store.set(k, Some(ok.into())); }
    }
    let locales = env.root.join("src").join("locales");
    let i18n = I18n::new(&locales, &store.text("app.language"));
    let user = user_dirs(&env);
    let library = Library::open(&env.data).or_else(|e| { crate::error!("Biblioteca: {e}"); Library::open(&std::env::temp_dir().join("Alado Rust")) }).expect("pasta temporária");
    let wall = Wall::new(&library.dir, env.root.join("src").join("main").join("transcode.ps1"));
    let build = env.root.join("build");
    let explore = Arc::new(Explore::new(&env.data, &env.root.join("efeitos-extras"), env.installed, i18n.clone()).expect("pasta de dados"));
    let to_ui = ui.clone();
    let ram = RamSupport::new(Box::new(Real), i18n.clone(), env.exe.clone(), env.data.clone(), build.clone(), Box::new(move |s| to_ui.emit("ram:status", s)));
    let starter = Starter { dir: build.join("biblioteca-inicial"), thumb_dir: env.data.join("thumbs").join("biblioteca-inicial"), store: store.clone(), delete_files: env.installed, thumbnail: thumb::library };
    match explore.release_leftovers(&user.effects) { Ok(v) if !v.is_empty() => crate::log!("Efeitos de uma instalação anterior devolvidos ao Descobrir: {}", names(&v)), Err(e) => crate::error!("Efeitos de uma instalação anterior: {e}"), _ => {} }
    match explore.refresh_extras() { Ok(v) if !v.is_empty() => crate::log!("Efeitos do pacote atualizados: {}", names(&v)), Err(e) => crate::error!("Efeitos do pacote (atualização): {e}"), _ => {} }
    migrations::wled_ids(&store);
    migrations::cooler_rotation(&store);
    migrations::screen_detail(&store);
    let mut a = App {
        catalog: Catalog::new(vec![], PathBuf::new(), PathBuf::new()), fresh_catalog: true, explore, ram, library, wall, starter, engine, cache: vec![], engine_fails: 0, engine_at: Instant::now(), stopped: None, system: json!({}), timers: BTreeMap::new(), next_timer: 1,
        tray: (false, false, 100.0), shortcuts: json!({}), profiles: Profiles::default(), usb: vec![], dropped: HashMap::new(), screen: None, screen_no: 0, screen_asked: vec![], excluded: false, sound: None, sound_no: 0, cooler: None, quitting: false, featured_picked: false, login: None, started, done: false, env, tx, ui, store, i18n, locales, user,
    };
    #[cfg(not(feature = "tela-falsa"))]
    let (screen, on) = (Arc::new(cooler::sys::Real), !a.env.no_hw);
    #[cfg(feature = "tela-falsa")]
    let (screen, on) = (Arc::new(cooler::falsa::Falsa), true);
    if on { let ui = a.ui.clone(); a.cooler = Some(Cooler::new(screen, a.i18n.clone(), cooler::level(a.store.get("cooler.brightness").as_ref()), move |s| ui.emit("cooler:state", s))); }
    a.build_catalog();
    a.assign_scopes();
    a.start();
    while !a.done {
        let wait = a.timers.keys().next().map(|k| k.0.saturating_duration_since(Instant::now()));
        let job = match wait { Some(d) => rx.recv_timeout(d), None => rx.recv().map_err(|_| RecvTimeoutError::Disconnected) };
        match job { Ok(j) => j(&mut a), Err(RecvTimeoutError::Timeout) => {} Err(_) => return }
        while let Some(e) = a.timers.first_entry().filter(|e| e.key().0 <= Instant::now()) { let f = e.remove(); f(&mut a); }
    }
}
fn names(v: &[PathBuf]) -> String { v.iter().map(|f| f.file_name().unwrap_or_default().to_string_lossy().into_owned()).collect::<Vec<_>>().join(", ") }

impl App {
    pub fn t(&self, k: &str) -> String { self.i18n.t(k) }
    pub fn after(&mut self, ms: u64, f: impl FnOnce(&mut App) + Send + 'static) -> u64 { let id = self.next_timer; self.next_timer += 1; self.timers.insert((Instant::now() + Duration::from_millis(ms), id), Box::new(f)); id }
    pub fn cancel(&mut self, id: u64) { self.timers.retain(|k, _| k.1 != id); }
    /// Roda fora da principal e responde ao pedido quando terminar.
    fn work(&self, id: u64, f: impl FnOnce(&Tx) -> Reply + Send + 'static) { let (tx, ui) = (self.tx.clone(), self.ui.clone()); std::thread::spawn(move || ui.reply(id, f(&tx))); }

    fn start(&mut self) {
        self.system = system_info();
        self.tray_menu();
        self.profiles_refresh();
        self.register_shortcuts();
        self.apply_login();
        self.start_engine();
        self.resume_ram();
        self.boot_retries();
        migrations::media_to_library(&self.store, &mut self.library);
        migrations::starter_names(&mut self.library);
        self.assign_scopes();
        let live: Vec<String> = self.library.items.iter().filter_map(|i| i.get("id")?.as_str().map(String::from)).collect();
        self.wall.fit.tidy(&live);
        self.wall_start();
    }
    fn boot_retries(&mut self) {
        if !self.env.hidden && uptime_ms() >= 300_000.0 { return; }
        crate::log!("Início junto com o Windows: novas buscas de dispositivos em 10 s, 30 s e 60 s");
        for s in [10, 30, 60] { self.after(s * 1000, move |a| if !a.quitting { crate::log!("Busca de dispositivos (+{s} s)"); a.engine_send("rescan", json!({})); }); }
        self.retry_ram(1);
    }
    /// O driver das memórias pode não estar pronto logo depois do boot: insiste por até 2 minutos.
    fn retry_ram(&mut self, n: u32) {
        self.after(10_000, move |a| {
            if a.quitting || a.env.no_hw || !a.store.flag("ram.enabled") || n > 12 { return; }
            let (ram, tx) = (a.ram.clone(), a.tx.clone());
            std::thread::spawn(move || if !ram.helper_alive() { tx.run(move |a| { crate::log!("Auxiliar da RAM ainda não respondeu: tentativa {n}"); a.resume_ram(); a.retry_ram(n + 1); }); });
        });
    }

    // ---- ajustes
    fn plugin_folders(&self) -> Vec<String> {
        let own = self.env.root.join("plugins");
        let list = if self.env.no_hw { vec![own.join("virtual")] } else { [self.user.plugins.clone()].into_iter().chain(strings(self.store.get("pluginFolders")).into_iter().map(PathBuf::from)).chain([own]).collect() };
        list.into_iter().filter(|f| f.exists()).map(|f| f.to_string_lossy().into_owned()).collect()
    }
    /// O que o motor precisa saber de cada chave dos ajustes.
    fn engine_config(&self, key: &str) -> Option<Value> {
        Some(match key {
            "ram" => json!({ "enabled": !self.env.no_hw && self.store.flag("ram.enabled"), "connFile": paths(&self.env.data).conn.to_string_lossy() }),
            "virtualDevices" => self.store.flag("virtualDevices").into(),
            "wled" => if self.env.no_hw { json!([]) } else { self.store.get("wled").unwrap_or(json!([])) },
            "pluginFolders" => self.plugin_folders().into(),
            _ => return None,
        })
    }
    /// Grava e avisa quem precisa. Toda gravação passa por aqui.
    pub fn set(&mut self, path: &str, value: Option<Value>) {
        self.store.set(path, value);
        if let Some(id) = path.strip_prefix("devices.").and_then(|r| r.split('.').next()).filter(|i| !i.is_empty()) {
            let mut p = json!({ "id": id });
            if let Some(s) = self.store.get(&format!("devices.{id}")) { p["settings"] = s; }
            self.engine_send("settings", p);
        }
        let root = path.split('.').next().unwrap_or("");
        if let Some(c) = self.engine_config(root) { self.engine_send("config", json!({ root: c })); }
        match root {
            "app" => { self.apply_login(); self.apply_language(); }
            "profiles" if !path.starts_with("profiles.saved") => self.profiles_refresh(),
            "shortcuts" => self.register_shortcuts(),
            "wallpaper" => self.wall_start(),
            _ => {}
        }
    }
    fn apply_language(&mut self) {
        let lang = self.store.text("app.language");
        if lang == self.i18n.lang { return; }
        self.i18n = I18n::new(&self.locales, &lang);
        self.explore.set_language(self.i18n.clone());
        self.ram.set_language(self.i18n.clone());
        if let Some(c) = &self.cooler { c.set_language(self.i18n.clone()); }
        self.tray_menu();
        self.engine_send("config", json!({ "language": self.i18n.lang }));
    }
    fn i18n_payload(&self) -> Value { json!({ "lang": self.i18n.lang, "dict": *self.i18n.dict, "base": *self.i18n.base, "langs": i18n::LANGS.iter().map(|l| json!({ "id": l.0, "name": l.1 })).collect::<Vec<_>>() }) }
    /// Cópia de desenvolvimento nunca se registra para abrir com o Windows.
    fn apply_login(&mut self) {
        if !self.env.installed { return; }
        let on = self.store.flag("app.startWithWindows");
        let opening = self.login.is_none();
        if self.login.replace(on) == Some(on) { return; }
        // compatibilidade (não renomear): entradas com os nomes antigos do app saem sempre, para não sobrar caminho velho
        for old in ["electron.app.Hydraflow", "Hydraflow"] { winsys::set_run_entry(old, None); }
        let cmd = format!("\"{}\" --hidden", self.env.portable.as_ref().unwrap_or(&self.env.exe).display());
        // já registrado: gravar de novo religaria o que a pessoa desativou no Gerenciador de Tarefas
        if opening && on {
            let now = winsys::run_entry(OWN_NAME);
            if now.as_deref() == Some(&cmd) { return; }
            // a portátil também não toma o lugar do Alado instalado
            if self.env.portable.is_some() && now.and_then(|c| c.strip_prefix('"')?.split_once('"').map(|x| x.0.to_string())).is_some_and(|e| Path::new(&e).exists()) { return; }
        }
        winsys::set_run_entry(OWN_NAME, on.then_some(&cmd));
    }

    // ---- motor
    fn engine_send(&self, kind: &str, payload: Value) { if let Some(e) = &*hold(&self.engine) { e.send(kind, payload); } }
    fn start_engine(&mut self) {
        self.engine_at = Instant::now();
        let tx = self.tx.clone();
        let e = Engine::start(self.locales.clone(), Some(Arc::new(Hidapi)), Arc::new(move |k, v| { let k = k.to_string(); tx.run(move |a| a.on_engine(k, v)); }));
        let mut p = json!({ "deviceSettings": self.store.get("devices"), "systemInfo": self.system, "cachePath": self.env.data.join("plugin-cache.json"), "shutdownLog": self.env.data.join("shutdown-log.txt"), "language": self.i18n.lang, "noHardware": self.env.no_hw });
        for k in ["ram", "virtualDevices", "wled", "pluginFolders"] { p[k] = self.engine_config(k).unwrap_or_default(); }
        e.send("init", p);
        *hold(&self.engine) = Some(e);
        #[cfg(feature = "queda")]
        if self.engine_fails < 2 { self.after(6000, |a| a.engine_send("queda", Value::Null)); }
    }
    fn on_engine(&mut self, kind: String, payload: Value) {
        match kind.as_str() {
            "crashed" => return self.engine_crashed(),
            "stopped" => if let Some(f) = self.stopped.take() { f(self); },
            // o plugin mudou parâmetros ao salvar no dispositivo: guarda, e o motor recebe de volta para recarregar igual
            "deviceParams" => for (k, v) in payload["params"].as_object().cloned().unwrap_or_default() { self.set(&format!("devices.{}.params.{k}", text(&payload["id"])), Some(v)); },
            "device" => if let Some(Value::Array(list)) = self.cache.iter_mut().find(|c| c.0 == "devices").map(|c| &mut c.1) {
                match list.iter_mut().find(|d| d["id"] == payload["id"]) { Some(d) => *d = payload.clone(), None => list.push(payload.clone()) }
            },
            k if STATE_MESSAGES.contains(&k) => match self.cache.iter_mut().find(|c| c.0 == k) { Some(c) => c.1 = payload.clone(), None => self.cache.push((kind.clone(), payload.clone())) },
            _ => {}
        }
        self.ui.emit("engine", json!({ "type": kind, "payload": payload }));
    }
    /// O motor parou sozinho: recomeça em 1,5 s, 3 s, 6 s… até 1 min; volta ao normal depois de 1 min funcionando.
    fn engine_crashed(&mut self) {
        let e = self.i18n.tv("main.engineExited", json!({ "code": 1 }).as_object());
        self.ui.emit("engine", json!({ "type": "error", "payload": e }));
        *hold(&self.engine) = None;
        self.engine_fails = if self.engine_at.elapsed() > Duration::from_secs(60) { 0 } else { self.engine_fails + 1 };
        if self.quitting { if let Some(f) = self.stopped.take() { f(self); } return; }
        self.after((1500u64 << self.engine_fails.saturating_sub(1).min(10)).min(60_000), |a| { a.start_engine(); a.resume_ram(); });
    }
    /// RGB das memórias já ativado: (re)inicia o auxiliar pela tarefa agendada, sem pedir permissão.
    fn resume_ram(&self) {
        if self.env.no_hw || !self.store.flag("ram.enabled") { return; }
        let (ram, tx) = (self.ram.clone(), self.tx.clone());
        std::thread::spawn(move || if ram.resume_helper() { tx.run(|a| a.connect_ram()); });
    }
    fn connect_ram(&self) { self.engine_send("config", json!({ "ram": self.engine_config("ram") })); }

    // ---- avisos do Windows e da janela
    /// A página recarregou: o som era dela; a captura da tela continua, e a página nova pede de novo.
    pub fn page_loading(&mut self) { self.stop_sound(); self.wall_watch(false); }
    pub fn page_ready(&mut self) { crate::log!("[alado] janela pronta {} ms depois de abrir", self.started.elapsed().as_millis()); }
    /// Aparelho ligado ou desligado vem numa rajada: procura quando ela assenta e de novo 2 s depois.
    pub fn usb_changed(&mut self) {
        for t in std::mem::take(&mut self.usb) { self.cancel(t); }
        self.usb = [250, 2250].map(|ms| self.after(ms, |a| a.engine_send("usbChanged", json!({})))).to_vec();
    }
    pub fn suspend(&mut self) { self.engine_send("shutdown", json!({ "suspending": true })); }
    pub fn resume(&mut self) { crate::log!("Voltou da suspensão"); self.engine_send("resume", json!({})); self.resume_ram(); }
    pub fn unlocked(&mut self) { crate::log!("Tela desbloqueada: buscando dispositivos"); self.engine_send("rescan", json!({})); self.resume_ram(); }
    pub fn close_asked(&mut self) { if self.quitting { return; } if self.store.flag("app.closeToTray") { self.ui.run(|w| w.hide()); } else { self.quit(false); } }
    fn save_now(&self) { if let Err(e) = self.store.save_now() { crate::error!("Falha ao salvar a configuração: {e}"); } }
    pub fn session_end(&mut self, done: SyncSender<()>) {
        self.quitting = true;
        self.save_now();
        self.stopped = Some(Box::new(move |_| { let _ = done.send(()); }));
        self.engine_send("shutdown", json!({ "suspending": false }));
    }
    pub fn quit(&mut self, relaunch: bool) {
        if self.quitting { return; }
        self.quitting = true;
        self.stop_screen();
        self.stop_sound();
        self.ui.run(|w| { w.hide(); w.clear_hotkeys(); }); // sai da tela na hora; o motor ainda leva até ~2 s para parar direito
        self.profiles_teardown();
        self.wall_stop(|_| ());
        self.save_now();
        // a tela do watercooler volta ao modo dela antes de o motor parar
        let tx = self.tx.clone();
        match &self.cooler { Some(c) => c.close(move |_| tx.run(move |a| a.stop_engine(relaunch))), None => self.stop_engine(relaunch) }
    }
    fn stop_engine(&mut self, relaunch: bool) {
        self.stopped = Some(Box::new(move |a| { a.done = true; a.ui.run(move |w| { RELAUNCH.store(relaunch, std::sync::atomic::Ordering::Relaxed); w.close(); }); }));
        self.after(2000, |a| if let Some(f) = a.stopped.take() { f(a); });
        self.engine_send("shutdown", json!({ "suspending": false }));
    }

    // ---- Ambientação
    fn exclude(&mut self, on: bool) {
        self.ui.run(move |w| w.exclude_from_capture(on)); // sempre (a janela pode ter sido recriada); só o registro é por mudança
        if std::mem::replace(&mut self.excluded, on) != on { crate::log!("Captura de tela: janela do Alado {}", if on { "fora da captura (WDA_EXCLUDEFROMCAPTURE)" } else { "visível para capturas de novo" }); }
    }
    fn start_screen(&mut self, id: u64, fps: f64) {
        self.exclude(true);
        // dois pedidos seguidos: a resposta da captura vale para os dois
        let t = self.after(5000, move |a| { a.screen_asked.retain(|p| p.0 != id); a.ui.reply(id, Ok(json!({ "ok": false, "error": a.t("main.captureNoAnswer") }))); });
        self.screen_asked.push((id, t));
        if self.screen.is_none() {
            self.screen_no += 1;
            let (no, tx, ui, last) = (self.screen_no, self.tx.clone(), self.ui.clone(), Arc::new(Mutex::new(None)));
            self.screen = Some((no, Screen::new(Arc::new(move |e| match e {
                // direto para a janela; se ela estiver ocupada, só a imagem mais nova espera
                screen::Event::Frame(s) => if hold(&last).replace(s).is_none() { let last = last.clone(); ui.run(move |w| { let s = hold(&last).take(); if SCREEN_ON.load(std::sync::atomic::Ordering::Relaxed) == no { w.screen(s); } }); },
                screen::Event::Started { w, h, screen } => tx.run(move |a| a.screen_status(no, json!({ "type": "status", "ok": true, "w": w, "h": h, "screen": [screen.0, screen.1] }))),
                screen::Event::Failed(e) => tx.run(move |a| a.screen_status(no, json!({ "type": "status", "ok": false, "error": e }))),
                screen::Event::Died => tx.run(move |a| if a.screen.as_ref().is_some_and(|s| s.0 == no) { a.stop_screen(); let e = a.t("main.captureStopped"); a.ui.emit("screen:nativeStatus", json!({ "ok": false, "error": e })); }),
            }))));
            SCREEN_ON.store(no, std::sync::atomic::Ordering::Relaxed);
        }
        if let Some((_, s)) = &self.screen { s.start(fps, self.i18n.clone()); }
    }
    fn screen_status(&mut self, no: u64, s: Value) {
        if self.screen.as_ref().is_none_or(|c| c.0 != no) { return; }
        self.ui.emit("screen:nativeStatus", s.clone());
        for (id, t) in std::mem::take(&mut self.screen_asked) { self.cancel(t); self.ui.reply(id, Ok(s.clone())); }
    }
    fn stop_screen(&mut self) {
        SCREEN_ON.store(0, std::sync::atomic::Ordering::Relaxed);
        self.screen = None;
        self.ui.run(|w| w.screen(None));
        self.exclude(false);
    }
    fn stop_sound(&mut self) { self.sound = None; self.sound_no = 0; }
    fn start_sound(&mut self, id: u64) {
        self.screen_no += 1;
        self.sound_no = self.screen_no; // o pedido que vale: desligar (ou recarregar a página) no meio da partida o cancela
        let (no, ui, tx) = (self.screen_no, self.ui.clone(), self.tx.clone());
        self.work(id, move |main| {
            let s = sound::start(Arc::new(move |e| match e {
                sound::Event::Block(b) => ui.run(move |w| w.sound(&b)),
                sound::Event::Ended => tx.run(move |a| if a.sound_no == no { a.stop_sound(); a.ui.emit("sound:ended", Value::Null); }),
            }))?;
            main.call(move |a| if a.sound_no == no { a.sound = Some(s); });
            Ok(Value::Null)
        });
    }

    // ---- bandeja e atalhos
    fn tray_menu(&self) {
        let (paused, off, bright) = self.tray;
        let b = js::round(bright / 25.0) * 25.0;
        let item = |k: &str, act: Act, enabled: bool| MenuItem::Item { label: self.t(k), enabled, act };
        let ui = |s: &str| Act::Ui(s.into());
        let menu = vec![
            item("main.trayOpen", Act::Open, true), MenuItem::Line,
            item("main.trayPrev", ui("prev"), !off), item("main.trayNext", ui("next"), !off), item(if paused { "main.trayResume" } else { "main.trayPauseOnly" }, ui("pause"), !off),
            MenuItem::Radio { label: self.t("main.trayBrightness"), enabled: !off, items: [25, 50, 75, 100, 125].map(|v| (format!("{v}%"), b == f64::from(v), Act::Ui(format!("brightness:{v}")))).to_vec() },
            item(if off { "main.trayAllOn" } else { "main.trayAllOff" }, ui("toggleOff"), true), MenuItem::Line, item("main.trayQuit", Act::Quit, true),
        ];
        self.ui.run(move |w| w.set_menu(menu));
    }
    fn set_tray(&mut self, s: &Value) {
        let b = js::to_number(s.get("brightness"));
        let next = (js::truthy(s.get("paused")), js::truthy(s.get("off")), if b.is_finite() { b.clamp(0.0, 125.0) } else { 0.0 });
        if next != self.tray { self.tray = next; self.tray_menu(); }
    }
    /// Se outro programa já tem a combinação, a tela mostra "em uso"; não tenta de novo sozinho.
    fn register_shortcuts(&mut self) {
        let (mut status, mut used, mut ask) = (Map::new(), vec![], vec![]);
        if self.store.flag("shortcuts.enabled") {
            for a in ACTIONS {
                let k = self.store.get(&format!("shortcuts.keys.{a}")).filter(|v| js::truthy(Some(v))).map(|v| js::to_str(&v)).unwrap_or_default();
                let k = effects::trim(&k).to_string();
                let st = if k.is_empty() { "none" } else if used.contains(&k.to_lowercase()) { "duplicate" } else { used.push(k.to_lowercase()); ask.push((a, k)); "" };
                status.insert(a.into(), st.into());
            }
        }
        for (a, s) in self.ui.call(move |w| { w.clear_hotkeys(); ask.into_iter().map(|(a, k)| (a, w.hotkey(&k, a))).collect::<Vec<_>>() }).unwrap_or_default() { status[a] = s.into(); }
        self.shortcuts = Value::Object(status);
        self.ui.emit("shortcuts:status", self.shortcuts.clone());
    }

    // ---- catálogo e biblioteca
    fn build_catalog(&mut self) {
        // a id das pastas extras não depende da posição na lista: favoritos, playlists e ajustes usam essas ids
        let mut s = vec![Source { key: "builtin".into(), dir: self.env.root.join("effects"), removable: false }, Source { key: "user".into(), dir: self.user.effects.clone(), removable: true }];
        for d in strings(self.store.get("effectFolders")) {
            let full = std::path::absolute(&d).unwrap_or(PathBuf::from(&d)).to_string_lossy().to_lowercase();
            let full = if full.len() > 3 { full.trim_end_matches('\\') } else { &full };
            s.push(Source { key: format!("extra-{}", &effects::sha1_hex(full.as_bytes())[..8]), dir: d.into(), removable: false });
        }
        self.catalog = Catalog::new(s, self.env.data.join("thumbs"), self.user.effects.clone());
        self.catalog.scan();
        for (f, id) in self.explore.installed_extras() { self.catalog.mark_extra(&f, &id); }
    }
    fn view(&self) -> View { View { files: self.catalog.files(), dir: self.env.data.join("thumbs") } }
    /// O "Em destaque" muda a cada vez que o PC liga (ou que o app abre junto com o Windows), sem repetir o anterior.
    fn pick_featured(&mut self, mut out: Value) -> Value {
        let boot = js::round((crate::base::clock::now_ms() as f64 - uptime_ms()) / 60_000.0);
        let cands: Vec<String> = out["items"].as_array().into_iter().flatten().filter(|i| i["installed"] != true).map(|i| text(&i["key"])).collect();
        let saved = self.store.get("featured").unwrap_or(json!({}));
        let old = saved["key"].as_str().filter(|k| !k.is_empty()).map(String::from);
        let new_boot = saved["boot"].as_f64().is_none_or(|b| (b - boot).abs() > 2.0);
        let mut key = old.clone();
        if new_boot || (self.env.hidden && !self.featured_picked) || !key.as_ref().is_some_and(|k| cands.contains(k)) {
            let pool: Vec<&String> = if cands.len() > 1 { cands.iter().filter(|k| Some(*k) != old.as_ref()).collect() } else { cands.iter().collect() };
            key = pool.get(random(pool.len())).map(|k| (*k).clone());
            self.set("featured", Some(json!({ "boot": js::num(boot), "key": key })));
        }
        self.featured_picked = true;
        out["featuredKey"] = key.into();
        out
    }
    fn media_usage(&self) -> Value {
        let id = |k: &str| self.library.by_path(&self.store.text(k)).and_then(|i| i.get("id")).cloned().unwrap_or_default();
        json!({ "wallpaper": id("wallpaper.file"), "cooler": id("cooler.image"), "wallpaperOn": self.store.flag("wallpaper.enabled") && self.store.flag("wallpaper.file"), "coolerOn": self.cooler_sending() })
    }
    fn cooler_on(&self) -> bool { self.store.get("cooler.enabled") != Some(Value::Bool(false)) }
    /// Há o que mostrar na tela. Sem imagem (ou com o envio desligado) ela fica no modo dela, e nada a toma.
    fn cooler_sending(&self) -> bool { self.cooler_on() && self.store.flag("cooler.image") }
    fn library_payload(&self, scope: &str) -> Value { let s = scope_of(scope); json!({ "items": self.library.list(s), "totalBytes": js::num(self.library.total_bytes(s)), "usage": self.media_usage() }) }
    fn assign_scopes(&mut self) {
        let u = self.media_usage();
        let r = self.library.assign_scopes(|i| {
            let (id, ext) = (i.get("id").cloned().unwrap_or_default(), i.get("ext").and_then(Value::as_str).unwrap_or(""));
            let (wall, cool) = (id == u["wallpaper"], id == u["cooler"]);
            let mut s = vec![];
            if !accepts("cooler", ext) || wall { s.push("wallpaper"); }
            if accepts("cooler", ext) && (cool || !wall) { s.push("cooler"); }
            if s.is_empty() { vec!["wallpaper"] } else { s }
        });
        if let Err(e) = r { crate::error!("Biblioteca (prateleiras): {e}"); }
    }
    /// Copia arquivos para a biblioteca. Ler e copiar (vídeo grande demora) fica fora da principal.
    fn import(&self, id: u64, list: Vec<String>, scope: String) {
        let dir = self.library.dir.clone();
        self.work(id, move |tx| {
            let sc = scope_of(&scope).unwrap_or("wallpaper");
            let mut out = library::Added::default();
            for f in list {
                let ext = files::ext_name(&f).to_lowercase();
                if !accepts(sc, &ext) { out.skipped.push((f, "type")); continue; }
                let r = (|| -> std::io::Result<Option<library::Added>> {
                    let p = Path::new(&f);
                    if !fs::metadata(p)?.is_file() { return Ok(None); }
                    let id = library::content_id(p)?;
                    let i2 = id.clone();
                    if !tx.call(move |a| a.library.get(&i2).is_some()).unwrap_or(false) { fs::copy(p, dir.join(format!("{id}{ext}")))?; }
                    let (f2, e2) = (f.clone(), ext.clone());
                    tx.call(move |a| a.library.adopt(&f2, &e2, &id, sc)).unwrap_or_else(|| Err(std::io::ErrorKind::Other.into())).map(Some)
                })();
                match r { Ok(Some(a)) => { out.added.extend(a.added); out.duplicates.extend(a.duplicates); } Ok(None) => out.skipped.push((f, "missing")), Err(_) => out.skipped.push((f, "error")) }
            }
            let added = out.json();
            Ok(tx.call(move |a| join(added, a.library_payload(&scope))).unwrap_or_default())
        });
    }
    pub fn dropped(&mut self, token: String, path: String) { self.dropped.insert(token, path); }
    /// Ajuste (recorte) de cada imagem, guardado com ela na biblioteca. `cfg`: já com o arquivo novo; `key`: campo do arquivo.
    fn apply_crop(&mut self, cfg: &mut Value, before: &Value, key: &str, scope: &str, patch: &Value) {
        let id = |l: &Library, v: &Value| l.by_path(v[key].as_str().unwrap_or("")).and_then(|i| Some((i.get("id")?.as_str()?.to_string(), i.get("crop").and_then(|c| c.get(scope)).cloned())));
        if cfg[key] != before[key] {
            // a imagem que sai leva o ajuste dela
            if let Some((old, None | Some(Value::Null))) = id(&self.library, before) { if before["fit"] == "cover" { let _ = self.library.set_crop(&old, scope, &before["transform"]); } }
            cfg["fit"] = "cover".into();
            cfg["transform"] = Transform::from(&id(&self.library, cfg).and_then(|i| i.1).unwrap_or_default()).json();
        }
        let Some(t) = patch.get("transform") else { return };
        cfg["transform"] = Transform::from(t).json();
        if let Some((cur, _)) = id(&self.library, cfg) { if cfg["fit"] == "cover" { let _ = self.library.set_crop(&cur, scope, &cfg["transform"]); } }
    }
    /// { ...papel de parede, running }
    fn wallpaper(&self) -> Value { join(self.store.get("wallpaper").unwrap_or_default(), json!({ "running": self.wall.running() })) }

    // ---- pedidos da janela
    pub fn handle(&mut self, id: u64, ch: &str, args: Vec<Value>) {
        let null = Value::Null;
        let a = |i: usize| args.get(i).unwrap_or(&null);
        let s = |i: usize| text(a(i));
        if let Some(r) = self.answer(id, ch, &a, &s, &args) { self.ui.reply(id, r); }
    }
    /// None: a resposta vem depois.
    fn answer<'v>(&mut self, id: u64, ch: &str, a: &dyn Fn(usize) -> &'v Value, s: &dyn Fn(usize) -> String, args: &[Value]) -> Option<Reply> {
        let io = |e: std::io::Error| e.to_string();
        Some(Ok(match ch {
            "i18n:get" => self.i18n_payload(),
            "i18n:set" => { self.set("app.language", Some(i18n::normalize(&s(0)).into())); self.i18n_payload() }
            "store:get" => self.store.all(),
            "store:set" => {
                let (path, value) = (s(0), args.get(1).cloned());
                let follow = js::truthy(value.as_ref());
                self.set(&path, value);
                if path == "ui.themeFollow" { self.ui.run(move |w| w.set_follow_theme(follow)); }
                Value::Null
            }

            // a primeira lista já foi lida na abertura: não varre o disco duas vezes
            "effects:list" => { if !std::mem::take(&mut self.fresh_catalog) { self.build_catalog(); } self.catalog.list() }
            "effects:read" => return Some(self.catalog.read(&s(0)).map(Into::into)),
            "effects:import" => {
                let pick = Pick::Files { many: true, filter: Filter { name: self.t("main.effectsFilter"), exts: vec!["html".into(), "htm".into()] } };
                self.ui.pick(&self.tx, self.t("main.importEffect"), pick, move |a, r| {
                    let Some(list) = r else { return a.ui.reply(id, Ok(json!({ "imported": [] }))) };
                    // efeito de terceiro entra pelo Descobrir: só vai para a biblioteca quando a pessoa instalar
                    let r = a.explore.keep_local(&list).map(|v| json!({ "imported": v, "repeated": list.len() - v.len() })).map_err(|e| e.to_string());
                    a.ui.reply(id, r);
                });
                return None;
            }
            "effects:uninstall" => {
                let Some(file) = self.catalog.removable(&s(0)) else { return Some(Ok(json!({ "ok": false, "error": self.t("main.notRemovable") }))) };
                let f = file.to_string_lossy().into_owned();
                // desinstalar devolve ao Descobrir: o que veio de lá volta sozinho; o resto fica entre os recebidos
                let r = (if self.explore.tracks(&f) { Ok(vec![]) } else { self.explore.keep_local(&[f.clone()]) }).and_then(|_| self.catalog.remove(&s(0))).and_then(|()| self.explore.forget_file(&f));
                if let Err(e) = r { return Some(Ok(json!({ "ok": false, "error": e.to_string() }))); }
                self.build_catalog();
                json!({ "ok": true, "list": self.catalog.list() })
            }
            "effects:openFolder" => { process::open(&self.user.effects.to_string_lossy()); "".into() }
            "effects:saveThumb" => return Some(self.catalog.save_thumb(&js::to_str(a(0)), &s(1)).map(Into::into)),

            "explore:list" => {
                let (x, src, refresh, view) = (self.explore.clone(), strings(self.store.get("exploreSources")), js::truthy(Some(a(0))), self.view());
                self.work(id, move |tx| { let r = x.list(&src, refresh, &view).map_err(|e| e.to_string())?; Ok(tx.call(move |a| a.pick_featured(r)).unwrap_or_default()) });
                return None;
            }
            "explore:read" => { let (x, k) = (self.explore.clone(), s(0)); self.work(id, move |_| x.read(&k)); return None; }
            "explore:install" => {
                let (x, k, dir) = (self.explore.clone(), s(0), self.user.effects.clone());
                self.work(id, move |tx| {
                    let r = x.install(&k, &dir);
                    Ok(tx.call(move |a| {
                        a.build_catalog();
                        let list = a.catalog.list();
                        match r { Ok(f) => json!({ "ok": true, "file": f.to_string_lossy(), "list": list, "effectId": a.catalog.id_for(&f.to_string_lossy()) }), Err(e) => json!({ "ok": false, "error": e, "list": list, "effectId": null }) }
                    }).unwrap_or_default())
                });
                return None;
            }
            "explore:installMany" => {
                let (x, keys, dir) = (self.explore.clone(), strings(Some(a(0).clone())), self.user.effects.clone());
                self.work(id, move |tx| {
                    let (mut done, mut errors) = (vec![], vec![]);
                    for k in keys { match x.install(&k, &dir) { Ok(f) => done.push((k, f)), Err(e) => errors.push(e) } }
                    Ok(tx.call(move |a| { a.build_catalog(); json!({ "installed": done.iter().map(|(k, f)| json!({ "key": k, "effectId": a.catalog.id_for(&f.to_string_lossy()) })).collect::<Vec<_>>(), "errors": errors, "list": a.catalog.list() }) }).unwrap_or_default())
                });
                return None;
            }
            "explore:removeFromApp" => return Some(self.explore.remove_from_app(&s(0)).map(Into::into).map_err(io)),
            "explore:restoreRemoved" => return Some(self.explore.restore_removed().map(Into::into).map_err(io)),
            "explore:addSource" => {
                let (x, u) = (self.explore.clone(), s(0));
                if !u.to_lowercase().starts_with("https://") { return Some(Ok(json!({ "ok": false, "error": self.t("discover.needHttps") }))); }
                self.work(id, move |tx| Ok(match x.fetch_index(&u) {
                    Err(e) => json!({ "ok": false, "error": e }),
                    Ok(_) => tx.call(move |a| { let mut l = strings(a.store.get("exploreSources")); l.push(u); let l = dedup(l); a.set("exploreSources", Some(l.clone().into())); json!({ "ok": true, "sources": l }) }).unwrap_or_default(),
                }));
                return None;
            }
            "explore:removeSource" => self.drop_from("exploreSources", &s(0)),

            "components:list" => {
                let own = self.env.root.join("components");
                let f: Vec<PathBuf> = [self.user.components.clone()].into_iter().chain(strings(self.store.get("componentFolders")).into_iter().map(PathBuf::from)).chain([own]).filter(|f| f.exists()).collect();
                components::list(&f)
            }
            "ram:status" => { let r = self.ram.clone(); self.work(id, move |_| Ok(r.status())); return None; }
            "ram:enable" => {
                self.set("ram.enabled", Some(true.into()));
                let r = self.ram.clone();
                self.work(id, move |tx| {
                    let e = r.enable();
                    if e.ok { tx.run(|a| a.connect_ram()); }
                    let mut v = json!({ "ok": e.ok });
                    if let Some(m) = e.error { v["error"] = m.into(); }
                    if e.restart { v["restart"] = true.into(); }
                    Ok(v)
                });
                return None;
            }
            "app:relaunch" => { self.quit(true); Value::Null }

            "cooler:status" | "cooler:frame" | "cooler:ready" => {
                let (on, idle, ui) = (self.cooler_sending(), self.cooler_on(), self.ui.clone());
                // ligado, mas sem imagem escolhida: a aba diz isso, e não que o envio está desligado
                let r = move |mut v: Value| { if !on && idle && v["state"] == "disabled" { v["state"] = "idle".into(); } ui.reply(id, Ok(v)); };
                match (&self.cooler, ch) {
                    (Some(c), "cooler:status") => c.status(on, r),
                    (None, "cooler:status") => return Some(Ok(json!({ "state": "missing" }))),
                    (Some(c), "cooler:frame") if on => c.frame(b64::decode(&s(0)), r), // desligado ou sem imagem: um quadro atrasado não reconecta a tela
                    (Some(c), "cooler:ready") if on => c.ready(r),
                    (_, "cooler:frame") => return Some(Ok(false.into())),
                    _ => return Some(Ok(Value::Null)),
                }
                return None;
            }
            "cooler:imageData" => return Some(fs::read(self.store.text("cooler.image")).map(|b| b64::encode(&b).into()).map_err(io)),
            "cooler:set" => {
                let (before, patch) = (self.store.get("cooler").unwrap_or(json!({})), a(0).clone());
                let mut c = before.clone();
                for k in ["brightness", "fit", "enabled"] { if let Some(v) = patch.get(k) { c[k] = v.clone(); } }
                if has(&patch, "item") {
                    let item = text(&patch["item"]);
                    let f = self.library.get(&item).filter(|i| accepts("cooler", i.get("ext").and_then(Value::as_str).unwrap_or(""))).map(|i| self.library.file_of(i));
                    if f.is_some() { let _ = self.library.touch(&item, "cooler"); } // usada agora: vai para o começo da lista
                    c["image"] = f.map(|f| f.to_string_lossy().into_owned()).into();
                }
                self.apply_crop(&mut c, &before, "image", "cooler", &patch);
                self.set("cooler", Some(c.clone()));
                if let Some(l) = &self.cooler {
                    if has(&patch, "brightness") { l.brightness(cooler::level(c.get("brightness"))); }
                    if patch.get("enabled") == Some(&Value::Bool(false)) || (js::truthy(before.get("image")) && !js::truthy(c.get("image"))) { l.close(|_| ()); }
                }
                c
            }
            "wled:probe" => { let (h, i) = (js::to_str(a(0)), self.i18n.clone()); self.work(id, move |_| Ok(probe_wled(&h, &i))); return None; }
            "wled:set" => {
                let clean: Vec<Value> = a(0).as_array().into_iter().flatten().filter(|w| js::truthy(w.get("host")) && js::to_number(w.get("ledCount")) > 0.0)
                    .map(|w| json!({ "host": js::to_str(&w["host"]), "name": w.get("name").filter(|n| js::truthy(Some(n))).map(js::to_str).unwrap_or_default(), "ledCount": js::num(js::to_number(w.get("ledCount")).trunc().min(WLED_MAX_LEDS)) })).collect();
                self.set("wled", Some(clean.clone().into()));
                clean.into()
            }
            "wallpaper:get" => self.wallpaper(),
            "wallpaper:watchMemory" => { self.wall_watch(js::truthy(Some(a(0)))); Value::Null }
            "wallpaper:set" => {
                let (before, patch) = (self.store.get("wallpaper").unwrap_or(json!({})), a(0).clone());
                let mut w = before.clone();
                for k in ["enabled", "fit", "pauseFullscreen", "pauseMaximized"] { if let Some(v) = patch.get(k) { w[k] = v.clone(); } }
                if has(&patch, "item") {
                    let item = text(&patch["item"]);
                    let f = self.library.get(&item).map(|i| self.library.file_of(i));
                    if f.is_some() { let _ = self.library.touch(&item, "wallpaper"); } else { w["enabled"] = false.into(); }
                    w["file"] = f.map(|f| f.to_string_lossy().into_owned()).into();
                }
                self.apply_crop(&mut w, &before, "file", "wallpaper", &patch);
                // só o ajuste da imagem: o processo que está tocando aplica na hora, sem recomeçar
                if patch.as_object().is_none_or(|p| p.keys().all(|k| k == "transform")) { self.store.set("wallpaper", Some(w.clone())); self.wall_transform(&w["transform"], None); self.wall_refit(); }
                else { self.set("wallpaper", Some(w)); }
                self.wallpaper()
            }
            "app:memory" => self.memory(),

            "library:list" => self.library_payload(&s(0)),
            "library:import" => {
                let scope = s(0);
                let exts = library::exts().filter(|e| accepts(scope_of(&scope).unwrap_or("wallpaper"), e)).map(|e| e[1..].to_string()).collect();
                let pick = Pick::Files { many: true, filter: Filter { name: self.t("main.mediaFilter"), exts } };
                self.ui.pick(&self.tx, self.t("main.mediaPick"), pick, move |a, r| match r {
                    Some(l) => a.import(id, l, scope),
                    None => { let v = join(library::Added::default().json(), a.library_payload(&scope)); a.ui.reply(id, Ok(v)); }
                });
                return None;
            }
            "library:importPaths" => {
                let list = strings(Some(a(0).clone())).into_iter().map(|f| self.dropped.remove(&f).unwrap_or(f)).filter(|f| !f.is_empty()).collect();
                self.import(id, list, s(1));
                return None;
            }
            "library:move" => {
                let (i, from, to) = (s(0), s(1), s(2));
                let r = if self.library.get(&i).is_some() && scope_of(&from).is_some() { self.library.set_scope(&i, &to, true).and_then(|ok| if ok { self.library.set_scope(&i, &from, false) } else { Ok(false) }) } else { Ok(false) };
                if let Err(e) = r { return Some(Err(e.to_string())); }
                self.library_payload(&from)
            }
            "library:thumb" => {
                let i = s(0);
                let Some(f) = self.library.get(&i).map(|it| self.library.file_of(it)) else { return Some(Ok(Value::Null)) };
                self.work(id, move |tx| Ok(thumb::library(&f).and_then(|p| tx.call(move |a| a.library.save_thumb(&i, &p).ok().flatten()).flatten()).into()));
                return None;
            }
            "library:rename" => { if let Err(e) = self.library.rename(&s(0), &js::to_str(a(1))) { return Some(Err(e.to_string())); } self.library_payload(&s(2)) }
            "library:remove" => { self.library_remove(id, s(0), js::truthy(Some(a(1))), s(2)); return None; }
            "library:openFolder" => { process::open(&self.library.dir.to_string_lossy()); "".into() }
            "library:starter" => self.starter.list(&self.library, &s(0)),
            "library:installStarter" => { let r = self.starter.install(&mut self.library, &s(0), &s(1)); join(r, self.library_payload(&s(1))) }
            "library:removeStarter" => self.starter.remove(&s(0), &s(1)).into(),
            "library:restoreStarter" => self.starter.restore(&s(0)).into(),

            "screen:nativeStart" => { self.start_screen(id, js::to_number(Some(a(0)))); return None; }
            "screen:nativeStop" => { self.stop_screen(); Value::Null }
            "screen:source" => "screen:0:0".into(), // só a ponte usa; o som não depende da tela
            "sound:start" => { self.start_sound(id); return None; }
            "sound:stop" => { self.stop_sound(); Value::Null }

            "folders:add" => {
                let key = format!("{}Folders", s(0));
                self.ui.pick(&self.tx, self.t("main.pickFolder"), Pick::Folder, move |a, r| {
                    let mut l = strings(a.store.get(&key));
                    if let Some(f) = r.and_then(|r| r.into_iter().next()) { l.push(f); l = dedup(l); a.set(&key, Some(l.clone().into())); }
                    a.ui.reply(id, Ok(l.into()));
                });
                return None;
            }
            "folders:remove" => self.drop_from(&format!("{}Folders", s(0)), &s(1)),
            "folders:userDirs" => json!({ "base": self.user.base, "effects": self.user.effects, "plugins": self.user.plugins, "components": self.user.components }),
            "system:conflicts" => { let run = process::list(); CONFLICTS.iter().filter(|c| run.iter().any(|p| p.2 == c.0)).map(|c| c.1).collect::<Vec<_>>().into() }
            "tray:state" => { self.set_tray(a(0)); Value::Null }
            "shortcuts:status" => self.shortcuts.clone(),
            // gravando uma combinação em Ajustes: solta as nossas (o Windows engoliria as teclas antes da janela ver)
            "shortcuts:suspend" => { if js::truthy(Some(a(0))) { self.ui.run(|w| w.clear_hotkeys()); } else { self.register_shortcuts(); } Value::Null }
            "profiles:current" => self.profiles.current(),
            "profiles:windows" => { let own = self.env.exe.to_string_lossy().into_owned(); self.work(id, move |_| Ok(open_programs(&own))); return None; }
            "profiles:pickExe" => {
                let pick = Pick::Files { many: false, filter: Filter { name: self.t("main.programsFilter"), exts: vec!["exe".into()] } };
                self.ui.pick(&self.tx, self.t("main.pickProgram"), pick, move |a, r| a.work(id, move |_| Ok(r.and_then(|r| r.into_iter().next()).map_or(Value::Null, |f| json!({ "exe": f, "name": files::stem(&f), "icon": icon(&f) })))));
                return None;
            }
            "profiles:icon" => { let f = s(0); if !f.to_lowercase().ends_with(".exe") { Value::Null } else { self.work(id, move |_| Ok(icon(&f))); return None; } }

            "engine:snapshot" => self.cache.iter().map(|(k, v)| json!({ "type": k, "payload": v })).collect(),
            "engine:cmd" => { if UI_COMMANDS.contains(&s(0).as_str()) { self.engine_send(&s(0), a(1).clone()); } Value::Null }
            "shell:showItem" => { process::show_item(Path::new(&s(0))); Value::Null }
            _ => return Some(Err(format!("No handler registered for '{ch}'"))),
        }))
    }
    fn drop_from(&mut self, key: &str, what: &str) -> Value { let mut l = strings(self.store.get(key)); l.retain(|x| x != what); self.set(key, Some(l.clone().into())); l.into() }
    /// Em uso e sem `force`: só diz quem usa. Item que está também na outra prateleira só some desta.
    fn library_remove(&mut self, ask: u64, id: String, force: bool, scope: String) {
        let (u, sc) = (self.media_usage(), scope_of(&scope));
        let touches = |s: &str| sc.is_none_or(|x| x == s);
        let uses = |s: &str| touches(s) && u[s] == id;
        let users: Vec<&str> = ["wallpaper", "cooler"].into_iter().filter(|s| uses(s) && u[format!("{s}On")] == true).collect();
        if !users.is_empty() && !force { return self.ui.reply(ask, Ok(json!({ "ok": false, "inUse": users }))); }
        let cool = uses("cooler");
        // o arquivo só pode ser apagado depois que o papel de parede e a cópia dele o soltarem
        if uses("wallpaper") {
            self.wall_stop(move |a| { let w = join(a.store.get("wallpaper").unwrap_or(json!({})), json!({ "file": null, "enabled": false })); a.set("wallpaper", Some(w)); a.library_drop(ask, id, scope, cool); });
        } else { self.library_drop(ask, id, scope, cool); }
    }
    fn library_drop(&mut self, ask: u64, id: String, scope: String, cool: bool) {
        if cool {
            self.set("cooler.image", Some(Value::Null));
            self.ui.emit("cooler:imageCleared", true.into());
            // a tela guarda o último quadro enquanto está no modo ao vivo: solta-a, para a imagem excluída sair dela
            if let Some(c) = &self.cooler { c.close(|_| ()); }
        }
        let shared = scope_of(&scope).is_some_and(|x| self.library.get(&id).and_then(|i| i.get("scopes")?.as_array()).is_some_and(|a| a.iter().any(|s| s != x)));
        let sc = scope.clone();
        let end = move |a: &mut App, r: std::io::Result<bool>| { let v = match r { Ok(_) => json!({ "ok": true }), Err(e) => json!({ "ok": false, "error": e.to_string() }) }; let v = join(v, a.library_payload(&scope)); a.ui.reply(ask, Ok(v)); };
        if shared { let r = self.library.set_scope(&id, scope_of(&sc).unwrap_or(""), false); return end(self, r); }
        let tx = self.tx.clone();
        let i = id.clone();
        self.wall.fit.cancel(&i, move || tx.run(move |a| { let r = a.library.remove(&id); a.wall.fit.remove_copies(&id); end(a, r); }));
    }
    /// Memória do Alado inteiro em MB, como no Gerenciador de Tarefas. O motor mora no processo principal.
    fn memory(&self) -> Value {
        let mb = |b: u64| js::num(js::round(b as f64 / 1_048_576.0));
        let own = process::private_working_set(std::process::id()).unwrap_or(0);
        let (mut page, mut other) = (0, 0);
        for (pid, is_page) in self.ui.call(|w| w.processes()).unwrap_or_default() { let m = process::private_working_set(pid).unwrap_or(0); if is_page { page += m; } else { other += m; } }
        let wall = self.wall.pid().and_then(process::tree_memory);
        json!({ "window": mb(page), "engine": mb(own), "wallpaper": wall.map(mb), "other": mb(other), "total": mb(page + own + other + wall.unwrap_or(0)) })
    }
}
/// A captura que vale agora (0: nenhuma): um quadro que ainda estava a caminho não reaparece depois de desligar.
static SCREEN_ON: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
pub static RELAUNCH: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

fn icon(exe: &str) -> Value { thumb::icon(exe).map(|p| b64::png_url(&p)).into() }
/// Programas abertos agora, com o ícone, para "Adicionar programa".
fn open_programs(own: &str) -> Value {
    const SKIP: [&str; 9] = ["explorer", "applicationframehost", "textinputhost", "shellexperiencehost", "searchhost", "searchapp", "startmenuexperiencehost", "lockapp", "widgets"];
    process::open_windows(std::process::id()).into_iter().filter(|(e, _)| !files::same_path(e, own) && !SKIP.contains(&files::stem(e).to_lowercase().as_str()))
        .map(|(e, t)| json!({ "exe": e, "title": t, "name": files::stem(&e), "icon": icon(&e) })).collect()
}
/// Confere o endereço pela API JSON do próprio WLED: nome e quantidade de LEDs.
fn probe_wled(host: &str, i: &I18n) -> Value {
    let bad = |k: &str| json!({ "ok": false, "error": i.t(k) });
    let h = effects::trim(host);
    let h = h.strip_prefix("http://").or_else(|| h.strip_prefix("https://")).unwrap_or(h);
    let h = h.split('/').next().unwrap_or("");
    let (name, port) = h.split_once(':').map_or((h, None), |(a, b)| (a, Some(b)));
    if name.is_empty() || !name.chars().all(|c| c.is_ascii_alphanumeric() || "_.-".contains(c)) || port.is_some_and(|p| p.is_empty() || !p.bytes().all(|b| b.is_ascii_digit())) { return bad("main.badAddress"); }
    let Ok(r) = http::get(&format!("http://{h}/json/info"), None, 1 << 20, Duration::from_secs(4)) else { return bad("main.wledNoAnswer") };
    let Ok(v) = serde_json::from_slice::<Value>(&r.body) else { return bad("main.notWled") };
    let n = v.pointer("/leds/count").filter(|n| js::truthy(Some(n)));
    let Some(n) = n else { return bad("main.notWled") };
    let mut o = json!({ "ok": true, "host": name, "name": v.get("name").filter(|x| js::truthy(Some(x))).cloned().unwrap_or_else(|| format!("WLED {h}").into()), "ledCount": n });
    if let Some(ver) = v.get("ver") { o["version"] = ver.clone(); }
    o
}
