//! Vídeo do papel de parede na resolução do monitor. Um vídeo 4K num monitor 1080p decodifica 4× mais pixels do que a tela
//! mostra. Quando ele é bem maior do que o monitor precisa, o app toca uma cópia do tamanho certo, feita uma vez em segundo
//! plano pelo codificador do próprio Windows (transcode.ps1). O original fica intacto. Cópias em
//! biblioteca/otimizados/<id>-<L>x<A>.mp4.
use crate::base::{files, js, library::is_mp4};
use std::{collections::HashSet, fs, io::{Read, Seek, SeekFrom}, os::windows::process::CommandExt, path::{Path, PathBuf}, process::{Command, Stdio}, sync::{mpsc::{channel, Sender}, Arc, Mutex, MutexGuard}, time::{Duration, Instant, SystemTime}};

/// Só vale a pena com ganho de verdade: o vídeo precisa ter pelo menos 1,5× os pixels que o monitor pede.
const MIN_SAVING: f64 = 1.5;
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Probe { pub width: u32, pub height: u32, pub fps: u32, pub seconds: f64 }

fn be32(b: &[u8], p: usize) -> Option<u32> { Some(u32::from_be_bytes(b.get(p..p + 4)?.try_into().ok()?)) }
fn be64(b: &[u8], p: usize) -> Option<u64> { Some(u64::from_be_bytes(b.get(p..p + 8)?.try_into().ok()?)) }
/// Caixas de um trecho: (tipo, conteúdo).
fn boxes(b: &[u8]) -> Vec<(&[u8], &[u8])> {
    let (mut out, mut p) = (vec![], 0);
    while p + 8 <= b.len() { let n = be32(b, p).unwrap_or(0) as usize; if n < 8 || p + n > b.len() { break; } out.push((&b[p + 4..p + 8], &b[p + 8..p + n])); p += n; }
    out
}
fn child<'a>(b: &'a [u8], kind: &[u8]) -> Option<&'a [u8]> { boxes(b).into_iter().find(|x| x.0 == kind).map(|x| x.1) }
/// Largura, altura, quadros por segundo e duração do vídeo de um MP4/MOV (caixas moov/trak).
pub fn probe_mp4(file: &Path) -> Option<Probe> {
    let mut f = fs::File::open(file).ok()?;
    let size = f.metadata().ok()?.len();
    let mut pos = 0u64;
    let moov = loop {
        if pos + 8 > size { return None; }
        let mut h = [0u8; 16];
        f.seek(SeekFrom::Start(pos)).ok()?;
        let mut n = 0; while n < 16 { match f.read(&mut h[n..]).ok()? { 0 => break, r => n += r } }
        let (mut len, mut head) = (u64::from(be32(&h, 0)?), 8);
        if len == 1 { len = be64(&h, 8)?; head = 16; } else if len == 0 { len = size - pos; }
        if len < head { return None; }
        if &h[4..8] == b"moov" {
            if len > 64 << 20 { return None; }
            let mut b = vec![];
            f.seek(SeekFrom::Start(pos + head)).ok()?;
            f.take(len - head).read_to_end(&mut b).ok()?;
            break b;
        }
        pos = pos.checked_add(len)?;
    };
    for (_, trak) in boxes(&moov).into_iter().filter(|b| b.0 == b"trak") {
        let Some(mdia) = child(trak, b"mdia") else { continue };
        if child(mdia, b"hdlr").and_then(|h| h.get(8..12)) != Some(b"vide") { continue; }
        let (tkhd, mdhd) = (child(trak, b"tkhd")?, child(mdia, b"mdhd")?);
        let stts = child(mdia, b"minf").and_then(|m| child(m, b"stbl")).and_then(|s| child(s, b"stts"));
        // tkhd: largura e altura em ponto fixo 16.16 nos últimos 8 bytes
        let n = tkhd.len().checked_sub(8)?;
        let (width, height) = (be32(tkhd, n)? >> 16, be32(tkhd, n + 4)? >> 16);
        let v1 = mdhd.first() == Some(&1);
        let scale = f64::from(be32(mdhd, if v1 { 20 } else { 12 })?);
        let duration = if v1 { be64(mdhd, 24)? as f64 } else { f64::from(be32(mdhd, 16)?) };
        // stts: primeira duração de quadro (vídeos de papel de parede têm ritmo constante)
        let delta = stts.filter(|s| be32(s, 4).is_some_and(|n| n > 0)).and_then(|s| be32(s, 12)).unwrap_or(0);
        let fps = if delta > 0 { js::round(scale / f64::from(delta)) } else { 30.0 };
        if width == 0 || height == 0 || scale == 0.0 { return None; }
        return Some(Probe { width, height, fps: fps.clamp(1.0, 120.0) as u32, seconds: duration / scale });
    }
    None
}
fn even(n: f64) -> u32 { (js::round(n / 2.0) * 2.0).max(2.0) as u32 }
/// Tamanho que o vídeo precisa ter para encher (cover) ou caber (contain) no maior dos monitores (pixels reais). `zoom`: quanto
/// a pessoa aumentou a imagem. None: o vídeo já é do tamanho certo, toca o original.
pub fn target_size(w: u32, h: u32, screens: &[(f64, f64)], fit: &str, zoom: f64) -> Option<(u32, u32)> {
    let (w, h) = (f64::from(w), f64::from(h));
    let scale = screens.iter().map(|s| { let (a, b) = (s.0 / w, s.1 / h); (if fit == "contain" { a.min(b) } else { a.max(b) }) * zoom.max(1.0) }).fold(0.0, f64::max);
    if scale == 0.0 || scale * scale * MIN_SAVING > 1.0 { return None; }
    Some((even(w * scale), even(h * scale)))
}

/// Cópia a fazer.
#[derive(Clone, Debug)]
pub struct Pending { pub id: String, pub src: PathBuf, pub copy: PathBuf, pub size: (u32, u32), pub video: Probe }
/// O que tocar para um item, como a pessoa ajustou.
pub struct Ask<'a> { pub id: Option<&'a str>, pub file: &'a Path, pub screens: &'a [(f64, f64)], pub fit: &'a str, pub zoom: f64 }
type Seen = (PathBuf, u64, Option<SystemTime>);
#[derive(Default)]
struct State { running: Option<PathBuf>, failed: HashSet<PathBuf>, encoding: Option<Encoding>, probe: Option<(Seen, Option<Probe>)> }
struct Encoding { id: String, cancelled: bool, waiting: Vec<Box<dyn FnOnce() + Send>> }
type Job = Box<dyn FnOnce(&Worker) + Send>;
struct Worker { dir: PathBuf, script: PathBuf, st: Arc<Mutex<State>> }
pub struct VideoFit { dir: PathBuf, st: Arc<Mutex<State>>, tx: Sender<Job> }
fn hold(m: &Mutex<State>) -> MutexGuard<'_, State> { m.lock().unwrap_or_else(|e| e.into_inner()) }
fn copies(dir: &Path, id: &str) -> Vec<PathBuf> { fs::read_dir(dir).into_iter().flatten().flatten().map(|f| f.path()).filter(|p| p.file_name().is_some_and(|n| { let n = n.to_string_lossy(); n.starts_with(&format!("{id}-")) && n.ends_with(".mp4") })).collect() }

impl VideoFit {
    pub fn new(library: &Path, script: PathBuf) -> Self {
        let (tx, rx) = channel::<Job>();
        let (dir, st) = (library.join("otimizados"), Arc::new(Mutex::new(State::default())));
        let w = Worker { dir: dir.clone(), script, st: st.clone() };
        std::thread::spawn(move || for j in rx { j(&w); }); // uma cópia por vez
        Self { dir, st, tx }
    }
    pub fn remove_copies(&self, id: &str) { for f in copies(&self.dir, id) { let _ = fs::remove_file(f); } }
    /// Sobras de uma cópia interrompida e cópias de itens que saíram da biblioteca.
    pub fn tidy(&self, live: &[String]) {
        for f in fs::read_dir(&self.dir).into_iter().flatten().flatten() {
            let n = f.file_name().to_string_lossy().into_owned();
            if n.starts_with("parcial-") || !live.iter().any(|i| Some(i.as_str()) == n.split('-').next()) { let _ = fs::remove_file(f.path()); }
        }
    }
    /// Lembrado por arquivo: a aba Papel de Parede pergunta o estado a cada 5 s.
    fn probe(&self, file: &Path) -> Option<Probe> {
        let m = fs::metadata(file).ok()?;
        let key: Seen = (file.into(), m.len(), m.modified().ok());
        let mut st = hold(&self.st);
        if st.probe.as_ref().is_none_or(|p| p.0 != key) { st.probe = Some((key, probe_mp4(file))); }
        st.probe.as_ref().and_then(|p| p.1)
    }
    fn wanted(&self, a: &Ask) -> Option<Option<Pending>> {
        let id = a.id?;
        if !is_mp4(&files::ext_name(&a.file.to_string_lossy()).to_lowercase()) { return None; }
        Some(self.probe(a.file).and_then(|v| target_size(v.width, v.height, a.screens, a.fit, a.zoom).map(|size| Pending { id: id.into(), src: a.file.into(), copy: self.dir.join(format!("{id}-{}x{}.mp4", size.0, size.1)), size, video: v })))
    }
    /// O arquivo a tocar e, se existe uma cópia melhor a fazer, ela.
    pub fn pick(&self, a: &Ask) -> (PathBuf, Option<Pending>) {
        let Some(Some(p)) = self.wanted(a) else { return (a.file.into(), None) };
        if p.copy.exists() { return (p.copy, None); }
        let st = hold(&self.st);
        if st.failed.contains(&p.copy) || st.running.as_ref() == Some(&p.copy) { return (a.file.into(), None); }
        (a.file.into(), Some(p))
    }
    /// Situação da cópia, para a aba mostrar.
    pub fn state(&self, a: &Ask, playing: &Path) -> Option<&'static str> {
        let Some(p) = self.wanted(a)? else { return Some("not-needed") };
        if files::same_path(&playing.to_string_lossy(), &p.copy.to_string_lossy()) { return Some("in-use"); }
        if p.copy.exists() { return Some("ready"); }
        let st = hold(&self.st);
        Some(if st.running.as_ref() == Some(&p.copy) { "making" } else if st.failed.contains(&p.copy) { "failed" } else { "pending" })
    }
    /// Faz a cópia em segundo plano. `wanted`: chegada a vez, ela ainda serve?
    pub fn make(&self, p: Pending, wanted: impl Fn() -> bool + Send + 'static, done: impl FnOnce(Option<PathBuf>) + Send + 'static) {
        let _ = self.tx.send(Box::new(move |w| {
            if p.copy.exists() { return done(Some(p.copy)); }
            let failed = hold(&w.st).failed.contains(&p.copy);
            done(if failed || !wanted() || !p.src.exists() { None } else { w.encode(&p) });
        }));
    }
    /// Para a cópia deste item e chama `then` quando o codificador soltar o vídeo original (para poder excluir).
    pub fn cancel(&self, id: &str, then: impl FnOnce() + Send + 'static) {
        let mut st = hold(&self.st);
        match &mut st.encoding { Some(e) if e.id == id => { e.cancelled = true; e.waiting.push(Box::new(then)); } _ => { drop(st); then(); } }
    }
}
impl Worker {
    fn encode(&self, p: &Pending) -> Option<PathBuf> {
        { let mut st = hold(&self.st); st.running = Some(p.copy.clone()); st.encoding = Some(Encoding { id: p.id.clone(), cancelled: false, waiting: vec![] }); }
        let tmp = self.dir.join(format!("parcial-{}", p.copy.file_name().unwrap_or_default().to_string_lossy()));
        let r = fs::create_dir_all(&self.dir).map_err(|e| e.to_string()).and_then(|()| self.powershell(p, &tmp));
        let mut st = hold(&self.st);
        let e = st.encoding.take();
        // interrompida porque a pessoa excluiu o vídeo: não é falha
        if let Err(x) = &r { if e.as_ref().is_some_and(|e| !e.cancelled) { crate::error!("Papel de parede: cópia na resolução do monitor falhou {x}"); } }
        st.running = None;
        let ok = r.is_ok() && fs::metadata(&tmp).is_ok_and(|m| m.len() > 0) && { for f in copies(&self.dir, &p.id) { let _ = fs::remove_file(f); } fs::rename(&tmp, &p.copy).is_ok() };
        if !ok { let _ = fs::remove_file(&tmp); if e.as_ref().is_some_and(|e| !e.cancelled) { st.failed.insert(p.copy.clone()); } }
        drop(st);
        for f in e.map(|e| e.waiting).unwrap_or_default() { f(); }
        ok.then(|| p.copy.clone())
    }
    fn powershell(&self, p: &Pending, tmp: &Path) -> Result<(), String> {
        // ~0,17 bit por pixel: a mesma qualidade que o original 4K tem por pixel; nunca mais do que o próprio original
        let src = if p.video.seconds > 0.0 { fs::metadata(&p.src).map_err(|e| e.to_string())?.len() as f64 * 8.0 / p.video.seconds } else { f64::INFINITY };
        let rate = js::round((f64::from(p.size.0) * f64::from(p.size.1) * f64::from(p.video.fps) * 0.17).min(src).max(4e6));
        const QUIET: u32 = 0x0800_0000 | 0x0000_4000; // sem janela, prioridade abaixo do normal
        let mut c = Command::new("powershell.exe").args(["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File"]).arg(&self.script).arg("-In").arg(&p.src).arg("-Out").arg(tmp)
            .args(["-W", &p.size.0.to_string(), "-H", &p.size.1.to_string(), "-Fps", &p.video.fps.to_string(), "-Bitrate", &(rate as u64).to_string()])
            .creation_flags(QUIET).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().map_err(|e| e.to_string())?;
        fn all(r: Option<impl Read + Send + 'static>) -> std::thread::JoinHandle<String> { std::thread::spawn(move || { let mut b = vec![]; if let Some(mut r) = r { let _ = r.read_to_end(&mut b); } String::from_utf8_lossy(&b).into_owned() }) }
        let (o, e, start) = (all(c.stdout.take()), all(c.stderr.take()), Instant::now());
        let status = loop {
            if let Ok(Some(s)) = c.try_wait() { break Some(s); }
            if start.elapsed() > Duration::from_secs(600) || hold(&self.st).encoding.as_ref().is_some_and(|e| e.cancelled) { let _ = c.kill(); let _ = c.wait(); break None; }
            std::thread::sleep(Duration::from_millis(50));
        };
        let out = o.join().unwrap_or_default() + &e.join().unwrap_or_default();
        if status.is_some_and(|s| s.success()) && out.split(|c: char| !c.is_alphanumeric() && c != '_').any(|w| w == "ok") { return Ok(()); }
        let t = out.trim();
        Err(format!("({:?}): {}", status.and_then(|s| s.code()), &t[t.char_indices().rev().nth(299).map_or(0, |x| x.0)..]))
    }
}
