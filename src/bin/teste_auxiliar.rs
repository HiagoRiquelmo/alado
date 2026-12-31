//! Roda o auxiliar em Rust nos casos gravados do original (testes/smbus/auxiliar.cjs), com o mesmo PC simulado, e compara
//! operações no SMBus, respostas e log. uso: teste_auxiliar <saída> <locales>
use alado::smbus::{helper::{run, Board, Options}, pawnio::{Driver, System}, Fail, Res};
use serde_json::{json, Value};
use std::{cell::RefCell, collections::HashMap, io::{BufRead, BufReader, Write}, net::TcpStream, path::{Path, PathBuf}, rc::Rc, sync::{Arc, Mutex}, time::{Duration, Instant}};

struct Chip { spec: Value, at: u8, ptr: u16, regs: HashMap<u16, u8> }
struct Pc { spec: Value, log: Arc<Mutex<Vec<String>>>, ports: Vec<Vec<Chip>>, n: i64, locks: i64 }
struct Sys(Rc<RefCell<Pc>>);
struct Drv { pc: Rc<RefCell<Pc>>, kind: &'static str, port: std::cell::Cell<usize> }
fn within(l: &Value, k: i64) -> bool { l.as_array().is_some_and(|a| a.iter().any(|r| k >= r[0].as_i64().unwrap() && k < r[1].as_i64().unwrap())) }
fn bytes(v: &Value) -> Vec<u8> { v.as_array().map(|a| a.iter().map(|x| x.as_u64().unwrap() as u8).collect()).unwrap_or_default() }
impl Chip {
    fn new(spec: &Value) -> Self {
        let mut regs = HashMap::new();
        let mut text = |at: u16, s: &str| for (i, b) in s.bytes().chain([0]).enumerate() { regs.insert(at + i as u16, b); };
        if spec["type"] == "ene" { text(0x1000, spec["version"].as_str().unwrap()); if spec["micron"] == true { text(0x1030, "Micron"); } for (i, b) in bytes(&spec["table"]).into_iter().enumerate() { regs.insert(0x1C00 + i as u16, b); } }
        Self { at: spec["addr"].as_u64().unwrap() as u8, spec: spec.clone(), ptr: 0, regs }
    }
    fn put(&mut self, v: u8) { self.regs.insert(self.ptr, v); if self.at == 0x77 && self.ptr == 0x80F9 && self.regs.get(&0x80F8).map(|s| u64::from(*s)) == self.spec["slot"].as_u64() { self.at = v >> 1; } self.ptr += 1; }
}
impl Pc {
    fn say(&self, s: String) { self.log.lock().unwrap().push(s); }
    fn xfer(&mut self, kind: &str, port: usize, d: &[i64]) -> Option<Vec<i64>> {
        let (addr, rw, cmd, proto) = (d[0] as u8, d[1], d[2] as u8, d[3]);
        if within(&self.spec["nak"], self.n) { return None; }
        let mut chips: Vec<&mut Chip> = self.ports[port].iter_mut().filter(|c| c.at == addr).collect();
        let raw: Vec<u8> = d[4..].iter().flat_map(|v| v.to_le_bytes()).collect();
        let c = chips.first_mut()?;
        let kind_of = c.spec["type"].as_str().unwrap().to_string();
        if rw == 1 && proto == 5 {
            let r = if kind_of != "asrock" { return None } else { match cmd { 0 => &c.spec["version"], 0x33 => &c.spec["sizes"], _ => return None } };
            if r.is_null() { return None; }
            let (r, mut o, s) = (bytes(r), [0u8; 40], if kind == "I801" { 8 } else { 1 });
            o[0] = r.len() as u8; o[s..s + r.len()].copy_from_slice(&r);
            return Some(o.chunks(8).map(|c| i64::from_le_bytes(c.try_into().unwrap())).collect());
        }
        let mut v = 0u8;
        match kind_of.as_str() {
            "corsair" => { let info = bytes(&c.spec["info"]); if rw == 0 && cmd == 0x21 { c.ptr = 0; } if rw == 1 { v = match cmd { 0x43 => c.spec["id43"].as_u64().unwrap() as u8, 0x44 => c.spec["id44"].as_u64().unwrap() as u8, 0x40 => { c.ptr += 1; info.get(c.ptr as usize - 1).copied().unwrap_or(0) } 0x42 => alado::smbus::corsair::crc8(&info) ^ u8::from(c.spec["badCrc"] == true), _ => 0 }; } }
            "plain" => v = c.spec["value"].as_u64().unwrap() as u8,
            "ene" => if rw == 1 { v = if proto == 1 { 0 } else { match cmd { 0xA0..=0xAF => cmd - 0xA0, 0x81 => c.regs.get(&c.ptr).copied().unwrap_or(0), _ => 0 } }; } else {
                for x in chips { match (proto, cmd) { (3, 0) => x.ptr = u16::from_be_bytes([raw[0], raw[1]]), (2, 1) => x.put(raw[0]), (5, 3) => { if x.spec["noBlock"] == true { return None; } for b in &raw[1..=raw[0] as usize] { x.put(*b); } } _ => {} } }
            },
            _ => {}
        }
        Some(vec![v.into(), 0, 0, 0, 0])
    }
}
impl System for Sys {
    fn open(&self) -> Res<Box<dyn Driver>> {
        let p = self.0.borrow(); p.say("abre".into());
        if let Some(e) = p.spec["openError"].as_u64() { let key = match e { 2 | 3 => "ram.driverMissing", 5 => "ram.driverDenied", _ => "ram.driverOpen" }; return Err(Fail { code: Some(e as u32), ..Fail::new(format!("PawnIO open failed (Win32 error {e})")).text(key, json!({ "code": e })) }); }
        Ok(Box::new(Drv { pc: self.0.clone(), kind: "", port: 0.into() }))
    }
    fn lock(&self, ms: u32) -> bool { let mut p = self.0.borrow_mut(); let ok = !within(&p.spec["busy"], p.locks); p.locks += 1; p.say(format!("trava {ms} {ok}")); ok }
    fn unlock(&self) { self.0.borrow().say("solta".into()) }
}
impl Driver for Drv {
    fn load(&mut self, b: &[u8]) -> Res<()> {
        let p = self.pc.borrow(); p.say(format!("módulo {}", b.len()));
        self.kind = if p.spec["sizes"][0].as_u64() == Some(b.len() as u64) { "PIIX4" } else { "I801" };
        if p.spec["refuse"].as_array().is_some_and(|a| a.iter().any(|k| *k == self.kind)) { return Err(Fail::new("module refused by the driver (Win32 error 1)").text("ram.moduleRefused", json!({ "code": 1 }))); }
        Ok(())
    }
    fn execute(&self, name: &str, input: &[i64], out: usize) -> Res<Vec<i64>> {
        let mut p = self.pc.borrow_mut();
        if name == "ioctl_piix4_port_sel" { self.port.set(input[0] as usize); p.say(format!("porta {} {out}", input[0])); return if input[0] == 1 && p.spec["noAux"] == true { Err(Fail::new(format!("{name} falhou (erro 50)"))) } else { Ok(vec![0]) }; }
        let r = p.xfer(self.kind, self.port.get(), input); p.n += 1;
        let j = |v: &[i64]| v.iter().map(i64::to_string).collect::<Vec<_>>().join(",");
        p.say(format!("{} {} {out} = {}", self.port.get(), j(input), r.as_ref().map_or("erro".into(), |r| j(r))));
        r.ok_or_else(|| Fail::new(format!("{name} falhou (erro 121)")))
    }
}

struct Client { s: TcpStream, got: Arc<Mutex<Vec<Value>>>, closed: Arc<Mutex<bool>> }
impl Client {
    fn new(port: u16) -> Self {
        let s = TcpStream::connect(("127.0.0.1", port)).unwrap();
        let (r, got, closed) = (BufReader::new(s.try_clone().unwrap()), Arc::new(Mutex::new(vec![])), Arc::new(Mutex::new(false)));
        let (g, c) = (got.clone(), closed.clone());
        std::thread::spawn(move || { for l in r.lines().map_while(Result::ok) { g.lock().unwrap().push(serde_json::from_str(&l).unwrap()); } *c.lock().unwrap() = true; });
        Self { s, got, closed }
    }
    fn count(&self, t: &str) -> usize { self.got.lock().unwrap().iter().filter(|m| t.is_empty() || m["type"] == t).count() }
    fn is_closed(&self) -> bool { *self.closed.lock().unwrap() }
}
impl Drop for Client { fn drop(&mut self) { let _ = self.s.shutdown(std::net::Shutdown::Both); } }
fn until(f: impl Fn() -> bool) { let t = Instant::now(); while !f() && t.elapsed() < Duration::from_secs(20) { std::thread::sleep(Duration::from_millis(5)); } }
fn conn(dir: &Path) -> Option<(u16, String)> { let v: Value = serde_json::from_slice(&std::fs::read(dir.join("smbus.json")).ok()?).ok()?; Some((v["port"].as_u64()? as u16, v["token"].as_str()?.into())) }
fn start(spec: &Value, dir: &Path, modules: &Path, locales: &Path) -> Arc<Mutex<Vec<String>>> {
    std::fs::create_dir_all(dir.join("pawnio/modules")).unwrap();
    if spec["noModules"] != true { for f in ["SmbusPIIX4.bin", "SmbusI801.bin"] { std::fs::copy(modules.join(f), dir.join("pawnio/modules").join(f)).unwrap(); } }
    if let Some(l) = spec["lang"].as_str() { std::fs::write(dir.join("config.json"), json!({ "app": { "language": l } }).to_string()).unwrap(); }
    let log = Arc::new(Mutex::new(vec![]));
    let (l, spec, o) = (log.clone(), spec.clone(), Options { data_dir: dir.into(), exe: "x".into(), task_args: String::new(), register: false, install_driver: None, locales: locales.into() });
    std::thread::spawn(move || {
        let ports = spec["ports"].as_array().unwrap().iter().map(|p| p.as_array().unwrap().iter().map(Chip::new).collect()).collect();
        let b = |i: usize| spec["board"][i].as_str().unwrap().to_string();
        let board = Board { manufacturer: b(0), product: b(1) };
        run(o, Rc::new(Sys(Rc::new(RefCell::new(Pc { spec, log: l, ports, n: 0, locks: 0 })))), Some(board));
    });
    log
}
fn diff(what: &str, name: &str, w: &[String], g: &[String]) -> usize {
    if w == g { return 0; }
    let k = (0..w.len().max(g.len())).find(|&i| w.get(i) != g.get(i)).unwrap();
    println!("DIFERENTE [{name}] {what}: {} x {}, posição {k}\n   original {:?}\n   rust     {:?}", w.len(), g.len(), w.get(k), g.get(k));
    1
}
fn main() {
    let a: Vec<String> = std::env::args().collect();
    if a.len() > 3 { // ninguém conecta: sai em 90 s
        let (dir, t) = (PathBuf::from(&a[1]).join("ocioso"), Instant::now());
        let _ = std::fs::remove_dir_all(&dir);
        start(&json!({ "ports": [[], []], "board": ["", ""], "noModules": true }), &dir, Path::new(""), Path::new(&a[2]));
        while !dir.join("smbus.json").exists() || t.elapsed().as_secs() < 5 { std::thread::sleep(Duration::from_millis(50)); }
        while dir.join("smbus.json").exists() && t.elapsed().as_secs() < 120 { std::thread::sleep(Duration::from_millis(50)); }
        return println!("sem nenhum cliente, saiu em {:.1} s", t.elapsed().as_secs_f64());
    }
    let v: Value = serde_json::from_str(&std::fs::read_to_string(format!("{}/casos.json", a[1])).unwrap()).unwrap();
    let (root, modules, locales) = (PathBuf::from(&a[1]).join("rust"), PathBuf::from(v["modules"].as_str().unwrap()), PathBuf::from(&a[2]));
    let _ = std::fs::remove_dir_all(&root);
    let v = Arc::new(v);
    let total = v["cases"].as_array().unwrap().len();
    let jobs: Vec<_> = (0..total).map(|i| { let (v, dir, modules, locales) = (v.clone(), root.join(i.to_string()), modules.clone(), locales.clone()); std::thread::spawn(move || {
        let (spec, want) = (&v["cases"][i], &v["results"][i]);
        let log = start(spec, &dir, &modules, &locales);
        until(|| conn(&dir).is_some());
        let (port, token) = conn(&dir).expect("arquivo de conexão");
        let mut c = Client::new(port);
        c.s.write_all(format!("{}\n", json!({ "cmd": "auth", "token": token })).as_bytes()).unwrap();
        until(|| c.count("") > 0);
        for s in spec["steps"].as_array().unwrap() {
            let (s, h) = (s.as_str().unwrap(), c.count("hello"));
            c.s.write_all(s.replace("DETECT", "{\"cmd\":\"detect\"}\n").as_bytes()).unwrap();
            if s.contains("DETECT") { until(|| c.count("hello") > h); }
            std::thread::sleep(Duration::from_millis(150));
        }
        let list = |v: &Value| v.as_array().unwrap().iter().map(|x| x.as_str().map_or_else(|| x.to_string(), String::from)).collect::<Vec<_>>();
        let text = std::fs::read_to_string(dir.join("logs/memoria.log")).unwrap();
        let text: Vec<String> = text.split('\n').map(|l| { let l: String = l.chars().skip(27).collect(); match l.find("local ") { Some(k) if l.starts_with("Aguardando") => l[..k + 6].to_string() + "N", _ => l } }).collect();
        let name = spec["name"].as_str().unwrap();
        let (io, replies) = (log.lock().unwrap().clone(), c.got.lock().unwrap().iter().map(Value::to_string).collect::<Vec<_>>());
        diff("SMBus", name, &list(&want["io"]), &io) + diff("respostas", name, &list(&want["replies"]), &replies) + diff("log", name, &list(&want["log"]), &text)
    }) }).collect();
    let bad: usize = jobs.into_iter().map(|j| j.join().unwrap_or(1)).sum();
    println!("{total} casos do auxiliar, {bad} partes diferentes");
    let (port, token) = conn(&root.join((total - 1).to_string())).unwrap();
    let auth = |t: Value| format!("{}\n", json!({ "cmd": "auth", "token": t }));
    let gates = ["".into(), "{\"cmd\":\"colors\",\"addr\":24,\"rgb\":[1]}\n".into(), format!("oi\n{}", auth("x".into())), auth("z".repeat(48).into()), auth(5.into()), String::new(), "x".repeat(1_100_000), format!("\n\n{}", auth(token.into()))];
    let got: Vec<Value> = gates.iter().map(|m| { let (mut c, t) = (Client::new(port), Instant::now()); let _ = c.s.write_all(m.as_bytes()); until(|| c.is_closed() || c.count("") > 0); json!([c.count(""), c.is_closed(), t.elapsed().as_secs_f64().round()]) }).collect();
    println!("entrada do soquete: original {} · rust {}", v["gate"], Value::Array(got));
    // sem ninguém conectado, o auxiliar sai em 15 s e apaga o arquivo de conexão
    let (f, t) = (root.join("0/smbus.json"), Instant::now());
    until(|| !f.exists());
    println!("saída sem clientes: {:.1} s depois do último teste, arquivo apagado: {}", t.elapsed().as_secs_f64(), !f.exists());
}
