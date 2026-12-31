//! O watercooler novo com o Windows e a tela simulados: mesmas situações de testes/cooler/original.cjs.
use alado::{base::i18n::I18n, cooler::{gamdias::frame, sys::diagnosis, Cooler, Serial, Sys}, engine::hid::{Api, Device, Endpoint}};
use serde_json::{json, Value};
use sha1::{Digest, Sha1};
use std::{path::Path, sync::{mpsc::channel, Arc, Mutex}, time::Duration};
type Log = Arc<Mutex<Vec<Value>>>;
fn sha(b: &[u8]) -> String { Sha1::digest(b).iter().map(|x| format!("{x:02x}")).collect::<String>()[..12].into() }
struct Fake { cfg: Value, log: Log, count: Arc<Mutex<(u64, u64)>> }
struct Port { cfg: Value, log: Log, count: Arc<Mutex<(u64, u64)>>, name: String, hid: bool, input: Vec<u8> }
fn answer(kind: &str, body: Option<&str>) -> Vec<u8> {
    let ok = format!("1 200\r\nAckNumber=1\r\n{}\r\n{}", body.filter(|b| !b.is_empty()).map(|b| format!("ContentType=json\r\nContentLength={}\r\n", b.len())).unwrap_or_default(), body.unwrap_or(""));
    // a tela manda um byte por caractere
    match kind { "silent" | "none" => vec![], "checksum" => { let mut f = frame("1 200\r\n\r\n"); f[4] ^= 1; f } "short" => vec![0x5A, 1, 2, 0x5A], "nostatus" => frame("oi tudo bem"), "half" => ascii(&ok)[..9].to_vec(), "double" => [ascii(&ok), ascii(&ok)].concat(), k if !k.is_empty() => frame(&format!("1 {k}\r\n\r\n")), _ => ascii(&ok) }
}
/// Como Buffer.from(texto, 'ascii') do Node: só o byte baixo de cada caractere.
fn ascii(t: &str) -> Vec<u8> {
    let b: Vec<u8> = t.chars().map(|c| c as u32 as u8).collect();
    let n = b.len() + 5; let mut raw = vec![(n >> 8) as u8, n as u8]; raw.extend(b); raw.push(raw.iter().fold(0u8, |s, x| s.wrapping_add(*x)));
    let mut o = vec![0x5A]; for b in raw { match b { 0x5A => o.extend([0x5B, 1]), 0x5B => o.extend([0x5B, 2]), b => o.push(b) } } o.push(0x5A); o
}
impl Drop for Port { fn drop(&mut self) { self.log.lock().unwrap().push(json!([if self.hid { "hidclosed" } else { "closed" }, self.name])); } }
impl Serial for Port {
    fn write(&mut self, b: &[u8]) -> Result<(), usize> {
        let n = { let mut c = self.count.lock().unwrap(); c.0 += 1; c.0 };
        if self.cfg["shortAt"] == n { self.log.lock().unwrap().push(json!(["w", "curta"])); return Err(2); }
        self.log.lock().unwrap().push(json!(["w", b.len(), sha(b)]));
        let t: String = b.iter().map(|c| *c as char).collect();
        let r = if b[0] == 0x5A && t.contains("POST ") {
            let name: String = t.split_once("POST ").unwrap().1.chars().take_while(|c| c.is_alphanumeric()).collect();
            let bad = self.cfg["bad"][&name].as_str();
            let mut r: Vec<u8> = self.cfg["junk"].as_str().map(|j| (0..j.len() / 2).map(|i| u8::from_str_radix(&j[i * 2..i * 2 + 2], 16).unwrap()).collect()).unwrap_or_default();
            r.extend(if name == "conn" && bad.is_none() { answer("", self.cfg["hello"].as_str()) } else { answer(bad.unwrap_or(""), None) });
            r
        } else if b.len() < 1024 { answer(self.cfg["image"].as_str().unwrap_or(""), None) } else { return Ok(()) };
        self.input.extend(r);
        Ok(())
    }
    fn read(&mut self, _: u32) -> Vec<u8> { let k = self.input.len().min(self.cfg["slice"].as_u64().unwrap_or(4096) as usize); if k == 0 { std::thread::sleep(Duration::from_millis(5)); } self.input.drain(..k).collect() }
}
impl Device for Port {
    fn write(&mut self, b: &[u8]) -> Result<usize, String> { let n = { let mut c = self.count.lock().unwrap(); c.1 += 1; c.1 }; if self.cfg["hidFail"] == n { return Err("Cannot write to hid device".into()); } self.log.lock().unwrap().push(json!(["h", b.len(), sha(b)])); Ok(b.len()) }
    fn read(&mut self, _: i32) -> Result<Vec<u8>, String> { Ok(vec![]) }
    fn send_feature(&mut self, _: &[u8]) -> Result<usize, String> { Ok(0) }
    fn get_feature(&mut self, _: u8, _: usize) -> Result<Vec<u8>, String> { Ok(vec![]) }
}
impl Fake { fn port(&self, name: &str, hid: bool) -> Port { Port { cfg: self.cfg.clone(), log: self.log.clone(), count: self.count.clone(), name: name.into(), hid, input: vec![] } } }
impl Sys for Fake {
    fn serial_ports(&self) -> Vec<(String, &'static str)> { self.cfg["ports"].as_array().unwrap().iter().filter_map(|p| Some((p[0].as_str()?.into(), alado::cooler::gamdias::MODELS.iter().find(|m| m.id == p[1])?.id))).collect() }
    fn hid(&self) -> &dyn Api { self }
    fn open_serial(&self, name: &str) -> Result<Box<dyn Serial>, u32> { self.log.lock().unwrap().push(json!(["open", name])); if let Some(e) = self.cfg["open"][name].as_u64() { return Err(e as u32); } Ok(Box::new(self.port(name, false))) }
    fn diagnose(&self) -> Value { diagnosis(self.cfg["pnp"].as_str().unwrap()) }
}
impl Api for Fake {
    fn list(&self) -> Result<Vec<Endpoint>, String> { Ok(self.cfg["hid"].as_array().unwrap().iter().map(|d| Endpoint { vendor_id: d[0].as_u64().unwrap() as u16, product_id: d[1].as_u64().unwrap() as u16, path: d[2].as_str().unwrap().into(), ..Default::default() }).collect()) }
    fn open(&self, p: &str) -> Result<Box<dyn Device>, String> { self.log.lock().unwrap().push(json!(["hid", p])); if let Some(e) = self.cfg["hidOpen"].as_str() { return Err(e.into()); } Ok(Box::new(self.port(p, true))) }
}
fn one(c: &Value) -> Value {
    let log: Log = Arc::default();
    let l2 = log.clone();
    let i = I18n::new(Path::new("ui/src/locales"), c["cfg"]["lang"].as_str().unwrap_or("pt-BR"));
    let k = Cooler::new(Arc::new(Fake { cfg: c["cfg"].clone(), log: log.clone(), count: Arc::default() }), i, 80.0, move |s| l2.lock().unwrap().push(json!(["state", s])));
    let img = |n: u64| (0..n).map(|i| (i * 7 + n) as u8).collect::<Vec<u8>>();
    let ask = |f: &dyn Fn(Box<dyn FnOnce(Value) + Send>)| { let (tx, rx) = channel(); f(Box::new(move |v| { let _ = tx.send(v); })); rx.recv().unwrap() };
    for op in c["ops"].as_array().unwrap() {
        let v = &op[1];
        let r = match op[0].as_str().unwrap() {
            "status" => ask(&|r| k.status(v == true, r)), "ready" => ask(&|r| k.ready(r)), "frame" => ask(&|r| k.frame(img(v.as_u64().unwrap()), r)), "close" => ask(&|r| k.close(r)),
            "two" => { let (tx, rx) = channel(); let t2 = tx.clone(); k.frame(img(v.as_u64().unwrap()), move |v| { let _ = t2.send((0, v)); }); k.frame(img(v.as_u64().unwrap()), move |v| { let _ = tx.send((1, v)); }); let mut a = [rx.recv().unwrap(), rx.recv().unwrap()]; a.sort_by_key(|x| x.0); json!([a[0].1, a[1].1]) }
            _ => { k.brightness(v.as_f64().unwrap()); std::thread::sleep(Duration::from_millis(60)); Value::Null }
        };
        log.lock().unwrap().push(json!(["=", op[0], r]));
    }
    let l = log.lock().unwrap().clone();
    json!({ "name": c["name"], "log": l })
}
fn main() {
    let a: Vec<String> = std::env::args().collect();
    if a.get(1).is_some_and(|x| x == "detectar") { use alado::cooler::{gamdias, sys::Real}; for i in gamdias::detect(&Real) { println!("{} {} {}", i.kind(), i.path, i.model.name); } println!("{}", Real.diagnose()); return; }
    let cs: Vec<Value> = serde_json::from_str(&std::fs::read_to_string(&a[1]).unwrap()).unwrap();
    // cada situação tem tela própria: todas juntas
    let out: Vec<Value> = std::thread::scope(|s| { let h: Vec<_> = cs.iter().map(|c| s.spawn(move || one(c))).collect(); h.into_iter().map(|h| h.join().unwrap()).collect() });
    println!("{}", Value::from(out));
}
