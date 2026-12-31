//! RGB de memória no app: driver PawnIO (oficial, assinado) + módulo SMBus oficial + auxiliar elevado.
//! As funções esperam (permissão do Windows, auxiliar subindo): chamar fora da thread da janela.
use super::unzip;
use crate::{base::{files, i18n::I18n, winsys}, smbus::protocol::{helper_args, paths, probe, task_name, Paths, LEGACY_TASK}};
use serde_json::{json, Value};
use std::{fs, path::{Path, PathBuf}, sync::{Arc, Condvar, Mutex, MutexGuard}, time::{Duration, Instant}};

const SETUP_API: &str = "https://api.github.com/repos/namazso/PawnIO.Setup/releases/latest";
const MODULES_API: &str = "https://api.github.com/repos/namazso/PawnIO.Modules/releases/latest";
const MODULE_FILES: [&str; 2] = ["SmbusPIIX4.bin", "SmbusI801.bin"];
const PROBE: Duration = Duration::from_millis(1500);

/// O que esta parte pede ao Windows e à internet. Os testes usam um simulado.
pub trait Sys: Send + Sync {
    fn driver_version(&self) -> Option<String> { winsys::machine_value("SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\PawnIO", "DisplayVersion") }
    fn scheduled_task(&self, name: &str) -> Option<(String, String)> { winsys::scheduled_task(name) }
    fn schtasks(&self, args: &[&str]) -> bool { winsys::schtasks(args).ok }
    fn elevate(&self, exe: &Path, args: &[String]) -> Result<(), String> { winsys::elevate(exe, args) }
    /// Roda um instalador interativo como administrador e espera ele terminar.
    fn install(&self, exe: &Path) -> Result<(), String> {
        let cmd = format!("$p = Start-Process -FilePath '{}' -Verb RunAs -Wait -PassThru; $p.ExitCode", exe.to_string_lossy().replace('\'', "''"));
        let r = winsys::run("powershell.exe", &["-NoProfile", "-NonInteractive", "-Command", &cmd], Duration::from_secs(600));
        if r.ok { Ok(()) } else { Err(r.err) }
    }
    fn probe(&self, conn: &Path) -> bool { probe(conn, PROBE) }
    fn sleep(&self, d: Duration) { std::thread::sleep(d) }
    /// Baixa um endereço: (status HTTP, conteúdo).
    fn fetch(&self, url: &str, accept: Option<&str>) -> Result<(u16, Vec<u8>), String>;
}

#[derive(Clone, Debug, PartialEq)]
pub struct Enabled { pub ok: bool, pub error: Option<String>, pub restart: bool }
struct Problem { msg: String, restart: bool }
impl From<String> for Problem { fn from(msg: String) -> Self { Self { msg, restart: false } } }

#[derive(Default)]
struct Flow { resuming: bool, resumed: bool, enabling: bool, enabled: Option<Enabled> }
#[derive(Default)]
struct Tasks { found: Option<String>, missing_at: Option<Instant> }
pub type OnStatus = Box<dyn Fn(Value) + Send + Sync>;
pub struct RamSupport {
    sys: Box<dyn Sys>, i18n: Mutex<I18n>, exe: PathBuf, data_dir: PathBuf, resources: PathBuf, paths: Paths, on_status: OnStatus,
    busy: Mutex<Option<String>>, tasks: Mutex<Tasks>, flow: Mutex<Flow>, done: Condvar,
}
fn hold<T>(m: &Mutex<T>) -> MutexGuard<'_, T> { m.lock().unwrap_or_else(|e| e.into_inner()) }

impl RamSupport {
    /// `resources`: onde o instalador do app deixa a pasta pawnio.
    pub fn new(sys: Box<dyn Sys>, i18n: I18n, exe: PathBuf, data_dir: PathBuf, resources: PathBuf, on_status: OnStatus) -> Arc<Self> {
        Arc::new(Self { sys, i18n: Mutex::new(i18n), exe, paths: paths(&data_dir), data_dir, resources, on_status, busy: Mutex::default(), tasks: Mutex::default(), flow: Mutex::default(), done: Condvar::new() })
    }
    pub fn set_language(&self, i: I18n) { *hold(&self.i18n) = i; }
    fn t(&self, key: &str) -> String { hold(&self.i18n).t(key) }
    fn tv(&self, key: &str, v: Value) -> String { hold(&self.i18n).tv(key, v.as_object()) }
    fn set_busy(&self, m: Option<String>) { hold(&self.busy).clone_from(&m); (self.on_status)(json!({ "busy": m })); }
    fn forget_task(&self) { *hold(&self.tasks) = Tasks::default(); }
    fn modules_in(dir: &Path) -> bool { MODULE_FILES.iter().any(|f| dir.join(f).exists()) }

    /// Tarefa agendada que serve para ESTE executável e esta pasta de dados. A de nome antigo ainda vale se apontar para cá;
    /// a de outra instalação "roda" sem fazer nada.
    fn valid_task(&self) -> Option<String> {
        let mut c = hold(&self.tasks);
        if c.found.is_some() { return c.found.clone(); }
        // "não existe" vale só por alguns segundos: logo depois do boot o Agendador pode demorar e responder vazio
        if c.missing_at.is_some_and(|t| t.elapsed() < Duration::from_secs(8)) { return None; }
        let (exe, dir) = (self.exe.to_string_lossy(), format!("--data-dir={}", self.data_dir.display()).to_lowercase());
        for name in [task_name(&exe), LEGACY_TASK.into()] {
            if self.sys.scheduled_task(&name).is_some_and(|t| files::same_path(&t.0, &exe) && t.1.to_lowercase().contains(&dir)) { c.found = Some(name); return c.found.clone(); }
        }
        c.missing_at = Some(Instant::now());
        None
    }
    /// O auxiliar responde de verdade? Arquivo de conexão de um auxiliar morto é apagado.
    pub fn helper_alive(&self) -> bool {
        if !self.paths.conn.exists() { return false; }
        if self.sys.probe(&self.paths.conn) { return true; }
        let _ = fs::remove_file(&self.paths.conn);
        false
    }
    fn wait_helper(&self, limit: Duration) -> bool {
        let t = Instant::now();
        while t.elapsed() < limit {
            if self.paths.conn.exists() && self.sys.probe(&self.paths.conn) { return true; }
            self.sys.sleep(Duration::from_millis(500));
        }
        false
    }
    pub fn status(&self) -> Value {
        let (driver, task, helper) = std::thread::scope(|s| { let (d, h) = (s.spawn(|| self.sys.driver_version()), s.spawn(|| self.helper_alive())); let t = self.valid_task(); (d.join().unwrap_or(None), t, h.join().unwrap_or(false)) });
        json!({ "driver": driver, "modules": Self::modules_in(&self.paths.modules), "task": task.is_some(), "helper": helper, "busy": *hold(&self.busy) })
    }

    fn download(&self, url: &str, accept: Option<&str>) -> Result<Vec<u8>, String> {
        let (status, body) = self.sys.fetch(url, accept)?;
        if (200..300).contains(&status) { Ok(body) } else { Err(self.tv("ram.http", json!({ "status": status, "url": url }))) }
    }
    /// (endereço, versão) do primeiro arquivo da última versão que serve.
    fn asset(&self, api: &str, fits: impl Fn(&str) -> bool) -> Result<(String, String), String> {
        let rel: Value = serde_json::from_slice(&self.download(api, Some("application/vnd.github+json"))?).map_err(|e| e.to_string())?;
        let tag = rel["tag_name"].as_str().unwrap_or("").to_string();
        let found = rel["assets"].as_array().into_iter().flatten().find(|a| a["name"].as_str().is_some_and(|n| fits(&n.to_lowercase())));
        match found.and_then(|a| a["browser_download_url"].as_str()) { Some(u) => Ok((u.into(), tag)), None => Err(self.tv("ram.assetMissing", json!({ "version": tag }))) }
    }
    /// Módulos SMBus oficiais (assinados, LGPL-2.1): os que vêm dentro do app ou, sem eles, os do repositório PawnIO.Modules.
    fn ensure_modules(&self) -> Result<(), String> {
        let dir = &self.paths.modules;
        if Self::modules_in(dir) { return Ok(()); }
        let io = |e: std::io::Error| e.to_string();
        let bundled = self.resources.join("pawnio").join("modules");
        if Self::modules_in(&bundled) { files::copy_all(&bundled, dir).map_err(io)?; if Self::modules_in(dir) { return Ok(()); } }
        self.set_busy(Some(self.t("ram.downloadingModule")));
        let (url, tag) = self.asset(MODULES_API, |n| n.ends_with(".zip"))?;
        let zip = self.download(&url, None)?;
        let bad = |e: String| self.tv("ram.zipBad", json!({ "error": e }));
        let mut n = 0;
        for e in unzip::read(&zip).map_err(bad)? {
            let base = files::base_name(&e.name);
            if MODULE_FILES.contains(&base.as_str()) { fs::create_dir_all(dir).map_err(io)?; fs::write(dir.join(base), e.read()?).map_err(io)?; n += 1; }
        }
        if n == 0 { return Err(self.t("ram.modulesMissing")); }
        fs::write(dir.join("VERSION.txt"), format!("PawnIO.Modules {tag} (LGPL-2.1) — https://github.com/namazso/PawnIO.Modules\n")).map_err(io)
    }
    /// Sem instalador embutido: baixa e executa o oficial do PawnIO (interativo; pede permissão de administrador).
    fn install_driver(&self) -> Result<Option<String>, String> {
        self.set_busy(Some(self.t("ram.downloadingDriver")));
        let (url, tag) = self.asset(SETUP_API, |n| n.ends_with("pawnio_setup.exe"))?;
        let exe = std::env::temp_dir().join(format!("PawnIO_setup-{tag}.exe"));
        fs::write(&exe, self.download(&url, None)?).map_err(|e| e.to_string())?;
        self.set_busy(Some(self.t("ram.installingDriver")));
        self.sys.install(&exe).map_err(|e| if e.to_lowercase().contains("cancel") { self.t("ram.installCancelled") } else if e.is_empty() { self.t("ram.installerFailed") } else { e })?;
        Ok(self.sys.driver_version())
    }

    /// Pela tarefa agendada, sem pedir permissão. true se o auxiliar respondeu.
    fn start_via_task(&self) -> bool {
        let Some(task) = self.valid_task() else { return false };
        self.sys.schtasks(&["/Run", "/TN", &task]) && self.wait_helper(Duration::from_secs(15)) // tarefa que o usuário não consegue iniciar: refaz
    }
    /// Abre o auxiliar como administrador (o Windows pede confirmação UMA vez): ele instala o driver, se faltar, e registra
    /// a tarefa para as próximas vezes.
    fn elevate_helper(&self, driver: Option<&Path>) -> Result<(), String> {
        let r = self.sys.elevate(&self.exe, &helper_args(&self.data_dir, true, driver));
        self.forget_task(); // a tarefa é (re)registrada agora: a próxima consulta lê de novo
        r.map_err(|e| if e == "cancelled" { self.t("ram.uacDenied") } else { e })
    }
    fn start_helper(&self, driver: Option<&Path>) -> Result<(), Problem> {
        if self.helper_alive() { return Ok(()); }
        self.set_busy(Some(self.t("ram.startingHelper")));
        if driver.is_none() && self.start_via_task() { return Ok(()); }
        self.set_busy(Some(self.t("ram.confirmUac")));
        self.elevate_helper(driver)?;
        self.set_busy(Some(self.t("ram.startingHelper")));
        if self.wait_helper(Duration::from_secs(if driver.is_some() { 120 } else { 30 })) { Ok(()) } else { Err(Problem { msg: self.t("ram.helperNoAnswer"), restart: true }) }
    }

    /// Na abertura do app e na volta da suspensão: só pela tarefa já autorizada, nunca pedindo permissão de surpresa.
    /// true se o auxiliar está respondendo. Chamadas ao mesmo tempo dividem a mesma tentativa.
    pub fn resume_helper(&self) -> bool {
        let mut f = hold(&self.flow);
        if f.resuming { while f.resuming { f = self.done.wait(f).unwrap_or_else(|e| e.into_inner()); } return f.resumed; }
        f.resuming = true;
        drop(f);
        let ok = self.helper_alive() || (Self::modules_in(&self.paths.modules) && self.sys.driver_version().is_some() && { self.set_busy(Some(self.t("devices.ramConnecting"))); self.start_via_task() });
        self.set_busy(None);
        let mut f = hold(&self.flow);
        (f.resuming, f.resumed) = (false, ok);
        self.done.notify_all();
        ok
    }
    /// Ativação com um clique (uma permissão do Windows). Dois cliques = uma ativação.
    pub fn enable(&self) -> Enabled {
        let mut f = hold(&self.flow);
        if f.enabling { while f.enabling { f = self.done.wait(f).unwrap_or_else(|e| e.into_inner()); } return f.enabled.clone().unwrap_or(Enabled { ok: false, error: None, restart: false }); }
        f.enabling = true;
        while f.resuming { f = self.done.wait(f).unwrap_or_else(|e| e.into_inner()); } // a abertura do app pode estar subindo o auxiliar agora
        drop(f);
        let r = match self.try_enable() { Ok(()) => Enabled { ok: true, error: None, restart: false }, Err(p) => Enabled { ok: false, error: Some(p.msg), restart: p.restart } };
        self.forget_task();
        self.set_busy(None);
        let mut f = hold(&self.flow);
        (f.enabling, f.enabled) = (false, Some(r.clone()));
        self.done.notify_all();
        r
    }
    fn try_enable(&self) -> Result<(), Problem> {
        let mut setup = None;
        if self.sys.driver_version().is_none() {
            setup = Some(self.resources.join("pawnio").join("PawnIO_setup.exe")).filter(|f| f.exists());
            if setup.is_none() && self.install_driver()?.is_none() { return Err(self.t("ram.noDriver").into()); } // instalação sem o driver embutido
        }
        self.ensure_modules()?;
        self.start_helper(setup.as_deref())
    }

    /// Pré-ativação feita pelo INSTALADOR (--setup-ram): não espera o auxiliar responder. Já ativado e funcionando: não
    /// pede nada.
    pub fn preinstall(&self, bundle: &Path) -> Result<(), String> {
        let (dir, setup) = (&self.paths.modules, bundle.join("PawnIO_setup.exe"));
        fs::create_dir_all(dir).map_err(|e| e.to_string())?;
        for f in MODULE_FILES.into_iter().chain(["VERSION.txt"]) {
            // versão nova do app pode trazer módulos mais novos
            let (src, dst) = (bundle.join("modules").join(f), dir.join(f));
            if src.exists() && fs::read(&dst).ok() != Some(fs::read(&src).map_err(|e| e.to_string())?) { fs::copy(src, dst).map_err(|e| e.to_string())?; }
        }
        if !Self::modules_in(dir) { return Err(self.t("ram.modulesMissing")); }
        let driver = self.sys.driver_version().is_some();
        // reinstalação: a tarefa existe E o usuário consegue iniciá-la (uma tarefa no estado quebrado é refeita)
        if driver && (self.helper_alive() || self.start_via_task()) { return Ok(()); }
        if !driver && !setup.exists() { return Err(self.t("ram.noDriver")); }
        self.elevate_helper((!driver).then_some(setup.as_path()))
    }
    /// Desinstalação: apaga a tarefa deste executável (costuma pedir a permissão do Windows).
    pub fn remove_task(&self) {
        let Some(task) = self.valid_task() else { return };
        let args = ["/Delete", "/TN", &task, "/F"];
        if !self.sys.schtasks(&args) {
            let root = std::env::var("SystemRoot").unwrap_or("C:\\Windows".into());
            let _ = self.sys.elevate(&Path::new(&root).join("System32").join("schtasks.exe"), &args.map(String::from));
        }
        self.forget_task();
    }
}
