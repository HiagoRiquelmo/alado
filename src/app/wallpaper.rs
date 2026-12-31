//! Papel de parede animado, do lado do app: um processo à parte, reiniciado a cada mudança de ajuste, a troca sem piscar,
//! a cópia na resolução do monitor e a memória que a aba Papel de Parede mostra.
use super::{core::{App, Timed}, window::Ui};
use crate::{base::{b64, files, js, library::kind_of, process, transform::Transform}, wallpaper::{desktop, fit::{Ask, VideoFit}}};
use serde_json::{json, Value};
use std::{fs, io::{BufRead, BufReader}, path::{Path, PathBuf}, process::{Command, Stdio}};

const TRANSFORM: &str = "papel-de-parede-ajuste.json";
struct Proc { no: u64, pid: u32, file: PathBuf, run: PathBuf, error: Option<String>, /** o anterior, que sai quando este estiver na tela */ prev: Option<u64>, limit: Option<u64>, then: Vec<Timed> }
pub struct Wall { pub fit: VideoFit, /** todos os que ainda não saíram */ procs: Vec<Proc>, current: Option<u64>, next: u64, displays: Option<u64>, memory: Option<u64> }
/// O que está escolhido: arquivo, ajuste à tela e quanto a pessoa aumentou a imagem.
struct Chosen { cfg: Value, file: PathBuf, id: Option<String>, screens: Vec<(f64, f64)>, fit: String, zoom: f64 }
impl Chosen { fn ask(&self) -> Ask<'_> { Ask { id: self.id.as_deref(), file: &self.file, screens: &self.screens, fit: &self.fit, zoom: self.zoom } } }
fn is_video(f: &Path) -> bool { kind_of(&files::ext_name(&f.to_string_lossy()).to_lowercase()) == "video" }

impl Wall { pub fn new(library: &Path, script: PathBuf) -> Self { Self { fit: VideoFit::new(library, script), procs: vec![], current: None, next: 1, displays: None, memory: None } }
    pub fn running(&self) -> bool { self.current.is_some() }
    pub fn pid(&self) -> Option<u32> { self.now().map(|p| p.pid) }
    fn now(&self) -> Option<&Proc> { self.procs.iter().find(|p| Some(p.no) == self.current) }
}
fn status(ui: &Ui, running: bool, error: Option<String>) { ui.emit("wallpaper:status", json!({ "running": running, "error": error })); }
impl App {
    fn wall_chosen(&self) -> Chosen {
        let cfg = self.store.get("wallpaper").unwrap_or(json!({}));
        let (file, t) = (cfg["file"].as_str().unwrap_or("").to_string(), Transform::from(&cfg["transform"]));
        Chosen { id: self.library.by_path(&file).and_then(|i| Some(i.get("id")?.as_str()?.to_string())), file: file.into(), screens: desktop::monitors().iter().map(|r| (f64::from(r.right - r.left), f64::from(r.bottom - r.top))).collect(), fit: cfg["fit"].as_str().unwrap_or("").into(), zoom: t.sx.max(t.sy).max(1.0), cfg }
    }
    /// O original ou a cópia na resolução do monitor. Sem cópia ainda: toca o original e faz a cópia em segundo plano; pronta,
    /// o papel de parede troca para ela.
    fn wall_file(&mut self, c: &Chosen) -> PathBuf {
        let (file, pending) = self.wall.fit.pick(&c.ask());
        if let Some(p) = pending {
            let (src, fit) = (c.cfg["file"].clone(), c.cfg["fit"].clone());
            let wanted = move |a: &App| a.wall.running() && a.store.get("wallpaper.file").as_ref() == Some(&src) && a.store.get("wallpaper.fit").unwrap_or_default() == fit;
            // logo depois de ligar o PC a cópia espera um pouco: o Windows ainda está abrindo os outros programas
            let delay = if super::core::uptime_ms() < 300_000.0 { 30_000 } else { 0 };
            self.after(delay, move |a| {
                let (t1, t2, w2) = (a.tx.clone(), a.tx.clone(), wanted.clone());
                a.wall.fit.make(p, move || { let w = w2.clone(); t1.call(move |a| w(a)).unwrap_or(false) }, move |copy| if let Some(copy) = copy { t2.run(move |a| if wanted(a) && a.wall.now().is_some_and(|p| p.file != copy) { a.wall_start(); }); });
            });
        }
        file
    }
    /// Monitor trocado: o tamanho certo do vídeo pode ter mudado.
    pub fn displays_changed(&mut self) {
        if let Some(t) = self.wall.displays.take() { self.cancel(t); }
        self.wall.displays = Some(self.after(3000, |a| a.wall_refit()));
    }
    /// O vídeo do tamanho certo mudou (outro monitor, ou a imagem aumentada na prévia)? Recomeça com o arquivo certo.
    pub fn wall_refit(&mut self) {
        let c = self.wall_chosen();
        if js::truthy(c.cfg.get("enabled")) && js::truthy(c.cfg.get("file")) && self.wall.now().is_some_and(|p| self.wall.fit.pick(&c.ask()).0 != p.file) { self.wall_start(); }
    }
    /// Mexer na prévia muda a área de trabalho na hora: o processo acompanha este arquivo. `run`: de qual processo é o ajuste.
    pub fn wall_transform(&self, t: &Value, run: Option<&Path>) {
        let run = run.or(self.wall.now().map(|p| p.run.as_path())).and_then(|r| r.file_name());
        let mut v = Transform::from(t).json();
        if let Some(r) = run { v["run"] = r.to_string_lossy().into(); }
        if let Err(e) = fs::write(self.env.data.join(TRANSFORM), v.to_string()) { crate::error!("Papel de parede (ajuste): {e}"); }
    }
    /// Começa (ou recomeça) com o que está nos ajustes. A falha vai para a aba.
    pub fn wall_start(&mut self) { if let Err(e) = self.wall_launch() { crate::error!("Papel de parede: {e}"); status(&self.ui, self.wall.running(), Some(e.to_string())); } }
    fn wall_launch(&mut self) -> std::io::Result<()> {
        let c = self.wall_chosen();
        let on = js::truthy(c.cfg.get("enabled")) && js::truthy(c.cfg.get("file"));
        if !on || !c.file.exists() {
            self.wall_stop(|_| ());
            status(&self.ui, false, on.then(|| self.t("main.fileGone")));
            return Ok(());
        }
        // o anterior continua tocando até o novo avisar que já está na tela; sobras de execuções antigas saem
        let prev = self.wall.now().map(|p| (p.no, p.run.clone()));
        for f in fs::read_dir(&self.env.data)?.flatten() {
            let n = f.file_name().to_string_lossy().into_owned();
            let ours = n.strip_prefix("papel-de-parede-").and_then(|n| n.strip_suffix(".run")).is_some_and(|d| !d.is_empty() && d.bytes().all(|b| b.is_ascii_digit()));
            if ours && prev.as_ref().is_none_or(|p| p.1 != f.path()) { let _ = fs::remove_file(f.path()); }
        }
        let run = self.env.data.join(format!("papel-de-parede-{}.run", crate::base::clock::now_ms()));
        fs::write(&run, "")?;
        let file = self.wall_file(&c);
        self.wall_transform(&c.cfg["transform"], Some(&run));
        let cfg = json!({ "file": file, "transformFile": self.env.data.join(TRANSFORM), "video": is_video(&file), "fit": c.cfg["fit"], "pauseFullscreen": c.cfg["pauseFullscreen"], "pauseMaximized": js::truthy(c.cfg.get("pauseMaximized")), "runFile": run, "parentPid": std::process::id(), "lang": self.i18n.lang, "dataDir": self.env.data });
        let mut child = Command::new(&self.env.exe).arg(format!("--alado-wallpaper={}", b64::encode(cfg.to_string().as_bytes()))).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn()?;
        let no = self.wall.next;
        self.wall.next += 1;
        let limit = prev.is_some().then(|| self.after(10_000, move |a| a.wall_handoff(no, true)));
        self.wall.procs.push(Proc { no, pid: child.id(), file, run, error: None, prev: prev.map(|p| p.0), limit, then: vec![] });
        self.wall.current = Some(no);
        let tx = self.tx.clone();
        std::thread::spawn(move || {
            for l in child.stdout.take().into_iter().flat_map(|o| BufReader::new(o).lines()).map_while(Result::ok) {
                if l.starts_with("pronto") { tx.run(move |a| a.wall_handoff(no, true)); }
                else if let Some(e) = l.strip_prefix("erro ") { let e = e.to_string(); tx.run(move |a| if let Some(p) = a.wall.procs.iter_mut().find(|p| p.no == no) { p.error = Some(e); }); }
            }
            let bad = !child.wait().is_ok_and(|s| s.success());
            tx.run(move |a| a.wall_exited(no, bad));
        });
        status(&self.ui, true, None);
        Ok(())
    }
    /// O novo está na tela (ou falhou, ou demorou demais): o anterior sai.
    fn wall_handoff(&mut self, no: u64, on_screen: bool) {
        let Some(p) = self.wall.procs.iter_mut().find(|p| p.no == no) else { return };
        let (prev, limit) = (p.prev.take(), p.limit.take());
        if let Some(t) = limit { self.cancel(t); }
        if let Some(prev) = prev { self.wall_retire(prev, on_screen); }
    }
    fn wall_exited(&mut self, no: u64, bad: bool) {
        self.wall_handoff(no, false);
        let Some(i) = self.wall.procs.iter().position(|p| p.no == no) else { return };
        let p = self.wall.procs.remove(i);
        if self.wall.current == Some(no) {
            self.wall.current = None;
            status(&self.ui, false, bad.then(|| p.error.unwrap_or_else(|| self.t("main.wallpaperStopped"))));
        }
        for f in p.then { f(self); }
    }
    /// Para o papel de parede; `then` roda quando o processo saiu (e soltou o arquivo que estava tocando).
    pub fn wall_stop(&mut self, then: impl FnOnce(&mut App) + Send + 'static) {
        let Some(no) = self.wall.current.take() else { return then(self) };
        if let Some(p) = self.wall.procs.iter_mut().find(|p| p.no == no) { p.then.push(Box::new(then)); }
        self.wall_retire(no, false);
    }
    /// `covered`: outro já está na tela por cima, então ele sai sem pedir ao Windows para redesenhar o fundo.
    fn wall_retire(&mut self, no: u64, covered: bool) {
        let Some(p) = self.wall.procs.iter().find(|p| p.no == no) else { return };
        if covered { let _ = fs::write(&p.run, "handoff"); } else { let _ = fs::remove_file(&p.run); }
        // se não sair sozinho em 3 s: encerra à força e pede ao Windows para redesenhar o papel de parede normal
        self.after(3000, move |a| if let Some(p) = a.wall.procs.iter().find(|p| p.no == no) { process::kill(p.pid); desktop::refresh(); });
    }
    /// Quanto o papel de parede gasta, medido só enquanto a aba está aberta.
    pub fn wall_watch(&mut self, on: bool) {
        if let Some(t) = self.wall.memory.take() { self.cancel(t); }
        if !on { return; }
        let c = self.wall_chosen();
        let (video, p) = (js::truthy(c.cfg.get("file")) && is_video(&c.file), self.wall.now());
        let mb = p.and_then(|p| process::tree_memory(p.pid)).map(|b| js::num(js::round(b as f64 / 1_048_576.0)));
        let copy = p.filter(|_| video).and_then(|p| self.wall.fit.state(&c.ask(), &p.file));
        self.ui.emit("wallpaper:memory", json!({ "running": p.is_some(), "mb": mb, "video": video, "pauseFullscreen": js::truthy(c.cfg.get("pauseFullscreen")), "copy": copy }));
        self.wall.memory = Some(self.after(5000, |a| a.wall_watch(true)));
    }
}
