//! Processo auxiliar do Alado para o RGB que fica no SMBus (roda como administrador). Expõe um soquete local com operações
//! RESTRITAS: detectar os aparelhos e mandar cores para os já detectados. Não há leitura/escrita genérica no SMBus.
use super::{asrock, bus::Bus, corsair, ene, pawnio::System, protocol, Chip, Dimm, Fail, Log, Res};
use crate::base::{clock, i18n::I18n, js, winsys};
use serde_json::{json, Value};
use std::{collections::HashMap, fs, io::{Read, Write}, net::{Shutdown, TcpListener, TcpStream}, path::{Path, PathBuf}, rc::Rc, sync::{mpsc::{channel, RecvTimeoutError, Sender}, Arc, Condvar, Mutex}, time::{Duration, Instant}};
use windows::Win32::Security::Cryptography::{BCryptGenRandom, BCRYPT_USE_SYSTEM_PREFERRED_RNG};

// Sem ninguém conectado o auxiliar sai: logo depois que o Alado fecha (elevado, ele prenderia o executável e o instalador
// não conseguiria trocar a versão), ou se o app nem chegou a conectar.
const IDLE_EXIT: Duration = Duration::from_secs(90);
const CLOSED_EXIT: Duration = Duration::from_secs(15);
const AUTH_LIMIT: Duration = Duration::from_secs(3);
const CHUNK: usize = 64 * 1024;

pub struct Options { pub data_dir: PathBuf, pub exe: PathBuf, pub task_args: String, pub register: bool, pub install_driver: Option<PathBuf>, pub locales: PathBuf }
/// Fabricante e modelo da placa-mãe, do SMBIOS que o Windows guarda no registro.
pub struct Board { pub manufacturer: String, pub product: String }
impl Board {
    pub fn read() -> Self {
        let v = |n| winsys::machine_value("HARDWARE\\DESCRIPTION\\System\\BIOS", n).unwrap_or_default();
        Self { manufacturer: v("BaseBoardManufacturer"), product: v("BaseBoardProduct") }
    }
}

/// Os barramentos e o que foi achado neles.
pub struct Hardware { sys: Rc<dyn System>, modules: PathBuf, board: Board, main: Bus, aux: Option<Option<Bus>>, pub dimms: Vec<Dimm> }
impl Hardware {
    pub fn new(sys: Rc<dyn System>, modules: PathBuf, board: Board) -> Self { Self { main: Bus::new(sys.clone()), sys, modules, board, aux: None, dimms: vec![] } }
    pub fn open(&mut self) -> Res<&'static str> { self.main.open(&self.modules, 0) }
    pub fn detect(&mut self, log: Log) -> Res<()> {
        let mut found = corsair::detect(&self.main, log)?;
        let taken: Vec<u8> = found.iter().map(|d| d.addr).collect();
        found.extend(ene::detect(&self.main, log, &taken));
        if found.is_empty() { log("Nenhuma memória RGB compatível encontrada (Corsair ou ENE/Aura Sync)".into()); }
        found.extend(self.detect_board(log));
        self.dimms = found;
        Ok(())
    }
    /// Barramento auxiliar do chipset (só AMD), aberto uma vez só.
    fn open_aux(&mut self, log: Log) -> Option<&Bus> {
        if self.aux.is_none() {
            let mut b = Bus::new(self.sys.clone());
            self.aux = Some(if self.main.kind != Some("PIIX4") { None } else {
                match b.open(&self.modules, 1) { Ok(_) => { log("SMBus auxiliar aberto".into()); Some(b) } Err(e) => { log(format!("SMBus auxiliar: {}", e.msg)); None } }
            });
        }
        self.aux.as_ref()?.as_ref()
    }
    /// Iluminação da placa-mãe (hoje, ASRock): nas AMD costuma estar no barramento auxiliar. Falha aqui nunca atrapalha as memórias.
    fn detect_board(&mut self, log: Log) -> Option<Dimm> {
        if !asrock::is_asrock(&self.board.manufacturer) { return None; }
        let (product, mut answered) = (self.board.product.clone(), false); // respondeu algo que não serviu: a busca já registrou o quê
        for aux in [true, false] {
            if aux && self.open_aux(log).is_none() { continue; }
            let bus = if aux { self.aux.as_ref()?.as_ref()? } else { &self.main };
            match asrock::detect(bus, aux, &product, &mut |m| { answered = true; log(m) }) { Ok(Some(d)) => return Some(d), Ok(None) => {} Err(e) => log(format!("Placa ASRock: {}", e.msg)) }
        }
        // as mais novas (B550, B650…) ficam no USB: quem cuida delas é o plugin ASRock_Polychrome_USB.js
        if !answered { log(format!("Placa ASRock {product}: nenhum controlador Polychrome respondeu no SMBus")); }
        None
    }
    pub fn set_colors(&mut self, i: usize, rgb: &[u8]) -> Res<()> {
        let d = &mut self.dimms[i];
        match &mut d.chip {
            Chip::Corsair { reverse } => corsair::set_colors(&self.main, d.addr, d.leds, *reverse, rgb),
            Chip::Ene { direct_reg, direct, prev } => ene::set_colors(&self.main, d.addr, d.leds, *direct_reg, direct, prev, rgb),
            Chip::Asrock { family, selects, aux, prev, .. } => asrock::set_colors(if *aux { self.aux.as_ref().and_then(Option::as_ref).unwrap_or(&self.main) } else { &self.main }, *family, selects, prev, rgb),
        }
    }
}

fn xml_escape(s: &str) -> String { s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;") }
/// XML da tarefa sob demanda com privilégio elevado; o usuário vai pelo SID.
pub fn task_xml(exe: &str, args: &str, sid: Option<&str>) -> String {
    let (exe, args, user) = (xml_escape(exe), xml_escape(args), sid.map_or(String::new(), |s| format!("<UserId>{s}</UserId>")));
    format!(r#"<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.3" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo><Description>Alado: controle de RGB das memorias ({exe})</Description></RegistrationInfo>
  <Principals><Principal id="Author">{user}<LogonType>InteractiveToken</LogonType><RunLevel>HighestAvailable</RunLevel></Principal></Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy><DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries><AllowStartOnDemand>true</AllowStartOnDemand><ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
  </Settings>
  <Actions Context="Author"><Exec><Command>{exe}</Command><Arguments>{args}</Arguments></Exec></Actions>
</Task>"#)
}
/// O app inicia o auxiliar depois por esta tarefa, sem pedir permissão de novo.
fn register_task(exe: &str, args: &str) -> String {
    let file = std::env::temp_dir().join(format!("alado-task-{}.xml", std::process::id()));
    let bytes: Vec<u8> = format!("\u{feff}{}", task_xml(exe, args, winsys::user_sid().as_deref())).encode_utf16().flat_map(u16::to_le_bytes).collect();
    let name = protocol::task_name(exe);
    let msg = match fs::write(&file, bytes) {
        Err(e) => format!("Falha ao registrar tarefa: {e}"),
        Ok(()) => {
            winsys::schtasks(&["/Delete", "/TN", &name, "/F"]); // tarefa velha, talvez num estado quebrado: fora
            let r = winsys::schtasks(&["/Create", "/TN", &name, "/XML", &file.to_string_lossy(), "/F"]);
            if r.ok { format!("Tarefa de inicialização registrada ({name})") } else { format!("Falha ao registrar tarefa: {}", if r.err.is_empty() { r.out } else { r.err }) }
        }
    };
    let _ = fs::remove_file(file);
    msg
}
/// Instalador oficial do PawnIO em silêncio.
fn install_driver(setup: &Path) -> String {
    let r = winsys::run(&setup.to_string_lossy(), &["-install", "-silent"], Duration::from_secs(300));
    format!("Driver PawnIO: instalador terminou com código {}{}", r.code.map_or("null".into(), |c| c.to_string()), if r.code == Some(3010) { " (pede reinício)" } else { "" })
}

enum Ev { Open(TcpStream), Data(u64), Closed(u64) }
/// Bytes que chegaram de um cliente: com o barramento ocupado eles se juntam, e só a última cor de cada pente é escrita.
type Inbox = Arc<(Mutex<Vec<u8>>, Condvar)>;
struct Peer { sock: TcpStream, inbox: Inbox, buf: Vec<u8>, authed: bool, since: Instant }
impl Peer { fn reply(&mut self, v: &Value) { let _ = self.sock.write_all((js::stringify(v, 0) + "\n").as_bytes()); } }
fn read_peer(id: u64, mut s: TcpStream, inbox: &Inbox, tx: &Sender<Ev>) {
    let mut b = vec![0u8; CHUNK];
    while let Ok(n) = s.read(&mut b) {
        if n == 0 { break; }
        let mut q = inbox.0.lock().unwrap_or_else(|e| e.into_inner());
        while q.len() >= CHUNK { q = inbox.1.wait(q).unwrap_or_else(|e| e.into_inner()); }
        let first = q.is_empty();
        q.extend_from_slice(&b[..n]);
        drop(q);
        if first && tx.send(Ev::Data(id)).is_err() { break; }
    }
    let _ = tx.send(Ev::Closed(id));
}
/// `v | 0` limitado a 0–255.
fn byte(v: &Value) -> u8 { let n = js::to_number(Some(v)); if n.is_finite() { ((n.trunc() % 4_294_967_296.0) as i64 as i32).clamp(0, 255) as u8 } else { 0 } }

struct Server { hw: Hardware, bus_error: Option<String>, token: String, dir: PathBuf, locales: PathBuf, log: PathBuf }
fn log_line(file: &Path, msg: &str) { let _ = fs::OpenOptions::new().create(true).append(true).open(file).and_then(|mut f| f.write_all(format!("[{}] {msg}\n", clock::iso(clock::now_ms())).as_bytes())); }
impl Server {
    /// O erro vai para a interface no idioma escolhido no app.
    fn error_text(&self, e: &Fail) -> String { e.text.as_ref().map_or_else(|| e.msg.clone(), |(k, v)| I18n::new(&self.locales, winsys::saved_language(&self.dir)).tv(k, v.as_object())) }
    fn detect(&mut self) {
        let file = self.log.clone();
        match self.hw.detect(&mut |m| log_line(&file, &m)) { Ok(()) => self.bus_error = None, Err(e) => { self.bus_error = Some(self.error_text(&e)); log_line(&file, &format!("Erro: {}", e.msg)); } }
    }
    fn hello(&self) -> Value { json!({ "type": "hello", "bus": self.hw.main.kind, "error": self.bus_error, "dimms": self.hw.dimms.iter().map(Dimm::json).collect::<Vec<_>>() }) }
    fn write(&mut self, p: &mut Peer, latest: &mut Vec<(usize, Vec<u8>)>) {
        for (i, rgb) in latest.drain(..) { if let Err(e) = self.hw.set_colors(i, &rgb) { p.reply(&json!({ "type": "error", "addr": self.hw.dimms[i].addr, "error": self.error_text(&e) })); } }
    }
    /// Trata o que chegou de um cliente. false = derrubar a conexão.
    fn data(&mut self, p: &mut Peer) -> bool {
        { let mut q = p.inbox.0.lock().unwrap_or_else(|e| e.into_inner()); p.buf.append(&mut q); p.inbox.1.notify_one(); }
        if p.buf.len() > 1_000_000 { return false; }
        let (mut latest, mut at) = (Vec::<(usize, Vec<u8>)>::new(), 0);
        while let Some(n) = p.buf[at..].iter().position(|b| *b == b'\n') {
            let msg = serde_json::from_str::<Value>(&String::from_utf8_lossy(&p.buf[at..at + n]));
            at += n + 1;
            let Ok(msg) = msg else { continue };
            if !p.authed {
                let given = msg["token"].as_str().unwrap_or("").as_bytes();
                if msg["cmd"] != "auth" || given.len() != self.token.len() || given.iter().zip(self.token.as_bytes()).fold(0, |a, (x, y)| a | (x ^ y)) != 0 { return false; }
                p.authed = true;
                let h = self.hello();
                p.reply(&h);
            } else if msg["cmd"] == "colors" {
                let Some(i) = msg["addr"].as_f64().and_then(|a| self.hw.dimms.iter().position(|d| f64::from(d.addr) == a)) else { continue };
                let Some(rgb) = msg["rgb"].as_array() else { continue };
                let rgb = rgb.iter().take(self.hw.dimms[i].leds * 3).map(byte).collect();
                match latest.iter_mut().find(|l| l.0 == i) { Some(l) => l.1 = rgb, None => latest.push((i, rgb)) }
            } else if msg["cmd"] == "detect" {
                self.write(p, &mut latest);
                if self.hw.main.is_open() { self.detect(); }
                let h = self.hello();
                p.reply(&h);
            }
        }
        p.buf.drain(..at);
        self.write(p, &mut latest);
        true
    }
}

/// Roda até ficar sem clientes. Todo o SMBus sai desta thread (a trava do Windows é por thread).
pub fn run(o: Options, sys: Rc<dyn System>, board: Option<Board>) -> i32 {
    let p = protocol::paths(&o.data_dir);
    if let Some(d) = p.log.parent() { let _ = fs::create_dir_all(d); }
    let log = |m: &str| log_line(&p.log, m);
    log("Auxiliar de memória iniciando");
    // mesma permissão do Windows: driver (se o app pediu) e a tarefa para as próximas vezes, antes de abrir o barramento
    if let Some(s) = o.install_driver.as_deref().filter(|s| s.exists()) { log(&install_driver(s)); }
    if o.register { let (exe, args, file) = (o.exe.to_string_lossy().into_owned(), o.task_args.clone(), p.log.clone()); std::thread::spawn(move || log_line(&file, &register_task(&exe, &args))); }

    let mut raw = [0u8; 24];
    if unsafe { BCryptGenRandom(None, &mut raw, BCRYPT_USE_SYSTEM_PREFERRED_RNG) }.is_err() { log("Sem números aleatórios do Windows"); return 1; }
    let token: String = raw.iter().map(|b| format!("{b:02x}")).collect();
    let hw = Hardware::new(sys, p.modules.clone(), board.unwrap_or_else(Board::read));
    let mut s = Server { hw, bus_error: None, token, dir: o.data_dir.clone(), locales: o.locales.clone(), log: p.log.clone() };
    match s.hw.open() {
        Ok(kind) => { log(&format!("SMBus aberto ({kind})")); s.detect(); }
        Err(e) => { s.bus_error = Some(s.error_text(&e)); log(&format!("Erro: {}", e.msg)); }
    }

    let listener = match TcpListener::bind(("127.0.0.1", 0)) { Ok(l) => l, Err(e) => { log(&format!("Servidor indisponível: {e}")); return 1; } };
    let port = listener.local_addr().map(|a| a.port()).unwrap_or(0);
    let pid = std::process::id();
    let info = json!({ "port": port, "token": s.token, "pid": pid, "started": clock::now_ms() });
    if let Err(e) = fs::write(&p.conn, js::stringify(&info, 0)) { log(&format!("Servidor indisponível: {e}")); return 1; }
    log(&format!("Aguardando o Alado na porta local {port}"));
    let (tx, rx) = channel();
    let accept = tx.clone();
    std::thread::spawn(move || for c in listener.incoming().flatten() { if accept.send(Ev::Open(c)).is_err() { return; } });

    let (mut peers, mut next, mut idle) = (HashMap::<u64, Peer>::new(), 0u64, Some(Instant::now() + IDLE_EXIT));
    loop {
        let limit = peers.values().filter(|c| !c.authed).map(|c| c.since + AUTH_LIMIT).chain(idle).min();
        let ev = match limit {
            Some(t) => match rx.recv_timeout(t.saturating_duration_since(Instant::now())) { Ok(e) => Some(e), Err(RecvTimeoutError::Timeout) => None, Err(_) => break },
            None => match rx.recv() { Ok(e) => Some(e), Err(_) => break },
        };
        let mut drop_peer = None;
        match ev {
            Some(Ev::Open(sock)) => {
                next += 1;
                let (_, inbox) = (sock.set_write_timeout(Some(Duration::from_millis(500))), Inbox::default());
                let Ok(r) = sock.try_clone() else { continue };
                let (id, i, tx) = (next, inbox.clone(), tx.clone());
                std::thread::spawn(move || read_peer(id, r, &i, &tx));
                peers.insert(id, Peer { sock, inbox, buf: vec![], authed: false, since: Instant::now() });
            }
            Some(Ev::Data(id)) => if let Some(c) = peers.get_mut(&id) { if !s.data(c) { drop_peer = Some(id); } else if c.authed { idle = None; } },
            Some(Ev::Closed(id)) => drop_peer = Some(id),
            None => {
                if idle.is_some_and(|t| Instant::now() >= t) { log("Sem clientes, encerrando"); break; }
                drop_peer = peers.iter().find(|(_, c)| !c.authed && c.since.elapsed() >= AUTH_LIMIT).map(|x| *x.0);
            }
        }
        if let Some(c) = drop_peer.and_then(|id| peers.remove(&id)) {
            let _ = c.sock.shutdown(Shutdown::Both);
            c.inbox.0.lock().unwrap_or_else(|e| e.into_inner()).clear(); // solta a thread de leitura
            c.inbox.1.notify_one();
            if c.authed && !peers.values().any(|c| c.authed) { idle = Some(Instant::now() + CLOSED_EXIT); }
        }
    }
    let mine = |c: Value| c["pid"] == pid;
    if fs::read(&p.conn).ok().and_then(|b| serde_json::from_slice(&b).ok()).is_some_and(mine) { let _ = fs::remove_file(&p.conn); }
    0
}
