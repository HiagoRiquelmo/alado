//! Repete no motor em Rust o roteiro gravado do original (testes/motor/motor.cjs), com o mesmo USB simulado, e compara
//! E/S de cada aparelho, mensagens e arquivos. uso: teste_motor <saída> <locales>
use alado::{base::files, engine::{hid::{Api, Device, Endpoint}, plugin::host::{Frame, Grid}, Engine}};
use serde_json::{json, Value};
use std::{collections::{BTreeMap, VecDeque}, path::PathBuf, sync::{Arc, Mutex}, time::Duration};

#[derive(Default)]
struct Bus { devices: Vec<Value>, present: Vec<usize>, log: Vec<String>, opens: Vec<i64>, writes: Vec<i64> }
struct Fake(Arc<Mutex<Bus>>);
struct Dev { bus: Arc<Mutex<Bus>>, i: usize, d: Value, q: VecDeque<Vec<u8>>, counts: Vec<u8>, swap: u8 }
fn within(f: &Value, k: i64) -> bool { f.as_array().is_some_and(|a| k >= a[0].as_i64().unwrap() && k < a[1].as_i64().unwrap()) }
fn rep(n: usize, o: &[(usize, u8)]) -> Vec<u8> { let mut r = vec![0; n]; for (i, v) in o { r[*i] = *v; } r }
fn list(b: &[u8]) -> String { b.iter().map(u8::to_string).collect::<Vec<_>>().join(",") }
impl Api for Fake {
    fn list(&self) -> Result<Vec<Endpoint>, String> {
        let b = self.0.lock().unwrap();
        let (s, n) = (|v: &Value| v.as_str().unwrap_or("").to_string(), |v: &Value| v.as_i64().unwrap_or(0));
        Ok(b.present.iter().map(|&i| &b.devices[i]).map(|d| Endpoint { path: s(&d["path"]), vendor_id: n(&d["vid"]) as u16, product_id: n(&d["pid"]) as u16, interface: n(&d["itf"]) as i32, usage: n(&d["usage"]) as u16, usage_page: n(&d["usagePage"]) as u16, serial: s(&d["serial"]), product: s(&d["product"]), manufacturer: s(&d["maker"]) }).collect())
    }
    fn open(&self, path: &str) -> Result<Box<dyn Device>, String> {
        let mut b = self.0.lock().unwrap();
        let i = b.devices.iter().position(|d| d["path"] == path).unwrap();
        let k = b.opens[i]; b.opens[i] += 1; b.log.push(format!("{path} open"));
        let d = b.devices[i].clone();
        if within(&d["failOpen"], k) { return Err(format!("cannot open device with path {path}: simulado")); }
        Ok(Box::new(Dev { bus: self.0.clone(), i, d, q: VecDeque::new(), counts: vec![1, 1, 10, 10, 2, 3, 0x1E, 8], swap: 0 }))
    }
}
impl Dev {
    fn put(&self, s: String) { self.bus.lock().unwrap().log.push(format!("{} {s}", self.d["path"].as_str().unwrap())); }
    fn count(&self) -> Result<(), String> { let mut b = self.bus.lock().unwrap(); let k = b.writes[self.i]; b.writes[self.i] += 1; if within(&self.d["failWrite"], k) { Err("Cannot write to hid device: simulado".into()) } else { Ok(()) } }
}
impl Drop for Dev { fn drop(&mut self) { self.put("close".into()); } }
impl Device for Dev {
    fn write(&mut self, b: &[u8]) -> Result<usize, String> {
        self.put(format!("w {}", list(b))); self.count()?;
        match self.d["kind"].as_str().unwrap() {
            "msi" => self.q = [rep(64, &[(0, 1), (1, 0x5A), (2, if b[1] == 0xB0 { 0x15 } else { 0 })])].into(),
            "eco" => self.q.push_back(vec![0, b[1], 7]),
            "asus" => { if b[1] == 0x82 { self.q.push_back(rep(65, &[(0, 0xEC), (1, 2), (2, 65), (3, 66), (4, 49)])); } if b[1] == 0xB0 { self.q.push_back(rep(65, &[(0, 0xEC), (1, 0x30), (6, 2), (31, 3), (33, 1)])); } }
            "asrock" => {
                let mut r = rep(64, &[(3, b[3])]);
                if b[1] == 0x14 { match b[3] { 1 => r[4] = 0xFF, 2 => r[4..12].copy_from_slice(&self.counts), 3 => r[4] = self.swap, _ => {} } }
                if b[1] == 0x15 && b[3] == 2 { self.counts = b[4..12].to_vec(); }
                if b[1] == 0x15 && b[3] == 3 { self.swap = b[4]; }
                self.q.push_back(r);
            }
            _ => {}
        }
        Ok(b.len())
    }
    fn read(&mut self, ms: i32) -> Result<Vec<u8>, String> { self.put(format!("r {ms}")); Ok(self.q.pop_front().unwrap_or_default()) }
    fn send_feature(&mut self, b: &[u8]) -> Result<usize, String> { self.put(format!("f {}", list(b))); self.count()?; Ok(b.len()) }
    fn get_feature(&mut self, id: u8, len: usize) -> Result<Vec<u8>, String> {
        self.put(format!("g {id},{len}"));
        if id == 9 { return Ok(vec![9, 8, 7]); }
        if id != 0x52 || self.d["kind"] != "msi" { return Err("could not get feature report from device: simulado".into()); }
        let mut r = vec![0xEE; 185]; r[0] = id; Ok(r)
    }
}

fn frames(p: &Value) -> Vec<(String, Frame)> {
    let data = |v: &Value| v.as_array().unwrap().iter().map(|x| x.as_u64().unwrap() as u8).collect::<Vec<_>>();
    let grid = |g: &Value| Grid { w: g["w"].as_u64().unwrap() as u32, h: g["h"].as_u64().unwrap() as u32, data: data(&g["data"]) };
    p.as_object().unwrap().iter().map(|(k, f)| (k.clone(), Frame { device: Some(grid(&f["device"])), subs: f["subs"].as_object().unwrap().iter().map(|(k, g)| (k.clone(), grid(g))).collect(), channels: f["channels"].as_object().unwrap().iter().map(|(k, b)| (k.clone(), data(b))).collect() })).collect()
}
/// O que muda por natureza: hora das linhas e a pilha dos erros (texto de cada motor JavaScript).
fn clean(v: &mut Value) {
    match v {
        Value::Object(m) => { m.shift_remove("t"); for (_, x) in m.iter_mut() { clean(x); } }
        Value::Array(a) => a.iter_mut().for_each(clean),
        Value::String(s) => if let Some(i) = s.find("\n    at ") { s.truncate(i); },
        _ => {}
    }
}
fn compare(name: &str, w: &[String], g: &[String]) -> usize {
    if w == g { println!("  igual      {name} ({})", w.len()); return 0; }
    println!("  DIFERENTE  {name}: original {} x rust {}", w.len(), g.len());
    let k = (0..w.len().max(g.len())).find(|&i| w.get(i) != g.get(i)).unwrap();
    for i in k..k + 3 { println!("    {i}\n      original {}\n      rust     {}", w.get(i).map_or("-", |s| &s[..s.floor_char_boundary(300)]), g.get(i).map_or("-", |s| &s[..s.floor_char_boundary(300)])); }
    1
}
fn main() {
    let a: Vec<String> = std::env::args().collect();
    let (node, dir) = (format!("{}/motor-node", a[1]), PathBuf::from(&a[1]).join("motor-rust"));
    let _ = std::fs::remove_dir_all(&dir); std::fs::create_dir_all(dir.join("dados")).unwrap();
    let load = |f: String| -> Value { serde_json::from_str(&std::fs::read_to_string(f).unwrap()).unwrap() };
    let script = load(format!("{}/roteiro.json", a[1]));
    let devices = script["devices"].as_array().unwrap().clone();
    let bus = Arc::new(Mutex::new(Bus { opens: vec![0; devices.len()], writes: vec![0; devices.len()], devices, ..Default::default() }));
    let msgs = Arc::new(Mutex::new(Vec::<Value>::new()));
    let m = msgs.clone();
    let e = Engine::start(a[2].clone().into(), Some(Arc::new(Fake(bus.clone()))), Arc::new(move |t: &str, p: Value| m.lock().unwrap().push(json!({ "type": t, "payload": p }))));
    for s in script["steps"].as_array().unwrap() {
        if let Some(p) = s["present"].as_array() { bus.lock().unwrap().present = p.iter().map(|x| x.as_u64().unwrap() as usize).collect(); continue; }
        let mut p = s["payload"].clone();
        if s["type"] == "init" { for (k, f) in [("cachePath", "plugin-cache.json"), ("shutdownLog", "shutdown-log.txt")] { p[k] = dir.join("dados").join(f).to_string_lossy().into(); } }
        if s["type"] == "frame" { e.frames(frames(&p)); } else { e.send(s["type"].as_str().unwrap(), p); }
        std::thread::sleep(Duration::from_millis(s["ms"].as_u64().unwrap()));
    }
    std::fs::write(dir.join("es.txt"), bus.lock().unwrap().log.join("\n")).unwrap();
    let mut bad = 0;
    let by_path = |l: Vec<String>| { let mut m: BTreeMap<String, Vec<String>> = BTreeMap::new(); for x in l { let (p, r) = x.split_once(' ').unwrap(); m.entry(p.into()).or_default().push(r.into()); } m };
    let (w, g) = (by_path(std::fs::read_to_string(format!("{node}/es.txt")).unwrap().lines().map(String::from).collect()), by_path(bus.lock().unwrap().log.clone()));
    println!("E/S por aparelho:");
    for k in w.keys().chain(g.keys().filter(|k| !w.contains_key(*k))) {
        // a ordem entre fechar a conexão de quadros e a do plugin não importa: vão para o fim do trecho
        let norm = |v: Option<&Vec<String>>| v.cloned().unwrap_or_default();
        bad += compare(k, &norm(w.get(k)), &norm(g.get(k)));
    }
    let mut want = load(format!("{node}/mensagens.json")).as_array().unwrap().clone();
    want.retain(|m| m["type"] != "ram" && m["type"] != "gpus");
    let mut got = msgs.lock().unwrap().clone();
    println!("mensagens por tipo:");
    for t in ["catalog", "devices", "device", "log", "logs", "hardwareSaveResult", "deviceParams", "error", "stopped"] {
        let pick = |v: &mut Vec<Value>| { let mut o: Vec<Value> = v.iter().filter(|m| m["type"] == t).map(|m| m["payload"].clone()).collect(); o.iter_mut().for_each(clean); if t == "log" || t == "device" { o.sort_by_key(|x| x["id"].as_str().unwrap_or("").to_string()); } let mut o = o.iter().map(Value::to_string).collect::<Vec<_>>(); if t == "devices" { o.dedup(); } o }; // as outras fontes repetem a lista igual
        bad += compare(t, &pick(&mut want), &pick(&mut got));
    }
    println!("arquivos:");
    for f in ["plugin-cache.json", "plugin-memory.json", "shutdown-log.txt"] {
        let rd = |d: &str| files::read_text(&PathBuf::from(d).join("dados").join(f)).unwrap_or_default().lines().filter(|l| !l.starts_with("    at ")).map(|l| if f.ends_with("txt") && l.contains("Z]") { l[27..].to_string() } else if l.starts_with("===") { l[29..].to_string() } else { l.to_string() }).collect::<Vec<_>>();
        bad += compare(f, &rd(&node), &rd(&dir.to_string_lossy()));
    }
    println!("{}", if bad == 0 { "TUDO IGUAL".into() } else { format!("{bad} partes diferentes") });
}
