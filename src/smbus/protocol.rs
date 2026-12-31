//! Contrato entre o app e o auxiliar de memória: onde ficam os arquivos, o nome da tarefa agendada e o soquete local
//! (uma linha JSON por mensagem; a primeira precisa ser { cmd: 'auth', token }).
use crate::base::{files, js};
use serde_json::{json, Value};
use sha1::{Digest, Sha1};
use std::{io::{BufRead, BufReader, Write}, net::{Shutdown, TcpStream}, path::{Path, PathBuf}, sync::{atomic::{AtomicBool, Ordering}, mpsc::{channel, Sender}, Arc, Mutex}, time::Duration};

/// Compatibilidade (não renomear): as tarefas já registradas no Windows têm este nome.
pub const LEGACY_TASK: &str = "HydraflowMemoriaRGB";
/// Tarefa agendada do auxiliar para um executável: cada instalação tem a sua.
pub fn task_name(exe: &str) -> String {
    let full = std::path::absolute(exe).unwrap_or_else(|_| exe.into()).to_string_lossy().to_lowercase();
    format!("{LEGACY_TASK}-{}", Sha1::digest(full.as_bytes()).iter().take(4).map(|b| format!("{b:02x}")).collect::<String>())
}

#[derive(Clone, Debug)]
pub struct Paths { pub modules: PathBuf, pub log: PathBuf, pub conn: PathBuf }
pub fn paths(data_dir: &Path) -> Paths { Paths { modules: data_dir.join("pawnio").join("modules"), log: data_dir.join("logs").join("memoria.log"), conn: data_dir.join("smbus.json") } }

pub const HELPER_FLAG: &str = "--smbus-helper";
/// `install_driver`: instalador oficial do PawnIO, para o auxiliar elevado instalar antes (mesma permissão do Windows).
pub fn helper_args(data_dir: &Path, register: bool, install_driver: Option<&Path>) -> Vec<String> {
    let mut a = vec![HELPER_FLAG.to_string(), format!("--data-dir={}", data_dir.display())];
    if register { a.push("--register-task".into()); }
    if let Some(d) = install_driver { a.push(format!("--install-driver={}", d.display())); }
    a
}
#[derive(Debug, PartialEq)]
pub struct HelperArgs { pub data_dir: PathBuf, pub register: bool, pub install_driver: Option<PathBuf>, pub task_args: String }
/// None se este processo não foi aberto como auxiliar. `args` sem o executável. `task_args`: a mesma linha, para a
/// tarefa agendada repetir (sem o que é só da ativação).
pub fn parse_helper_args(args: &[String], fallback: &Path) -> Option<HelperArgs> {
    if !args.iter().any(|a| a == HELPER_FLAG) { return None; }
    let val = |n: &str| args.iter().find_map(|a| a.strip_prefix(n)).filter(|v| !v.is_empty());
    Some(HelperArgs {
        data_dir: val("--data-dir=").map_or(fallback.into(), PathBuf::from),
        register: args.iter().any(|a| a == "--register-task"),
        install_driver: val("--install-driver=").map(PathBuf::from),
        task_args: args.iter().filter(|a| *a != "--register-task" && !a.starts_with("--install-driver=")).map(|a| format!("\"{a}\"")).collect::<Vec<_>>().join(" "),
    })
}

pub enum Event { Message(Value), Closed }
struct Shared { closed: AtomicBool, out: Mutex<Option<(Sender<String>, TcpStream)>>, on: Box<dyn Fn(Event) + Send + Sync> }
impl Shared {
    fn close(&self) {
        if self.closed.swap(true, Ordering::AcqRel) { return; }
        if let Some((_, s)) = self.out.lock().unwrap_or_else(|e| e.into_inner()).take() { let _ = s.shutdown(Shutdown::Both); }
        (self.on)(Event::Closed);
    }
}
/// Conexão com o auxiliar. `Closed` chega uma vez, quando ela cai ou é fechada.
pub struct Client(Arc<Shared>);
impl Client {
    /// O que for mandado antes de autenticar se perde: o auxiliar derrubaria a conexão.
    pub fn send(&self, v: &Value) { if let Some((tx, _)) = &*self.0.out.lock().unwrap_or_else(|e| e.into_inner()) { let _ = tx.send(js::stringify(v, 0) + "\n"); } }
    pub fn close(&self) { self.0.close() }
}
impl Drop for Client { fn drop(&mut self) { self.close() } }

/// Conecta e autentica em segundo plano. None se não houver arquivo de conexão.
pub fn connect(conn: &Path, on: impl Fn(Event) + Send + Sync + 'static) -> Option<Client> {
    let info: Value = serde_json::from_str(&files::read_text(conn).ok()?).ok()?;
    let (port, token) = (u16::try_from(info["port"].as_u64()?).ok()?, info["token"].clone());
    let s = Arc::new(Shared { closed: AtomicBool::new(false), out: Mutex::new(None), on: Box::new(on) });
    let me = s.clone();
    std::thread::Builder::new().name("Alado memórias".into()).stack_size(256 << 10).spawn(move || { let _ = serve(&me, port, token); me.close(); }).ok()?;
    Some(Client(s))
}
fn serve(s: &Arc<Shared>, port: u16, token: Value) -> std::io::Result<()> {
    let sock = TcpStream::connect(("127.0.0.1", port))?; // porta sem ninguém: o Windows insiste ~2 s
    sock.set_nodelay(true)?;
    let (tx, rx) = channel::<String>();
    let _ = tx.send(js::stringify(&json!({ "cmd": "auth", "token": token }), 0) + "\n");
    let mut w = sock.try_clone()?;
    {
        let mut out = s.out.lock().unwrap_or_else(|e| e.into_inner());
        if s.closed.load(Ordering::Acquire) { return Ok(()); }
        *out = Some((tx, sock.try_clone()?));
    }
    // quem escreve é outra thread: um auxiliar parado não segura o motor
    std::thread::Builder::new().name("Alado memórias envio".into()).stack_size(128 << 10).spawn(move || { for l in rx { if w.write_all(l.as_bytes()).is_err() { break; } } })?;
    let (mut r, mut line) = (BufReader::new(sock), vec![]);
    loop {
        line.clear();
        if r.read_until(b'\n', &mut line)? == 0 || line.last() != Some(&b'\n') { return Ok(()); }
        if s.closed.load(Ordering::Acquire) { return Ok(()); }
        if let Ok(m) = serde_json::from_str::<Value>(&String::from_utf8_lossy(&line)) { (s.on)(Event::Message(m)); }
    }
}
/// O auxiliar está mesmo de pé? Conecta, autentica e espera o "hello": o arquivo de conexão sobra quando ele morre sem
/// limpar, e o Windows reaproveita o número do processo.
pub fn probe(conn: &Path, wait: Duration) -> bool {
    let (tx, rx) = channel();
    let c = connect(conn, move |e| { let _ = match e { Event::Message(m) if m["type"] == "hello" => tx.send(true), Event::Closed => tx.send(false), _ => Ok(()) }; });
    c.is_some() && rx.recv_timeout(wait).unwrap_or(false)
}
