//! Repete no motor em Rust o roteiro de memórias gravado do original (testes/smbus/motor.cjs), com um auxiliar simulado.
//! uso: teste_ram <motor.json|ritmo.json> <locales>
use alado::engine::{plugin::host::{Frame, Grid}, Engine};
use serde_json::{json, Value};
use std::{io::{BufRead, BufReader, Write}, net::{Shutdown, TcpListener, TcpStream}, sync::{Arc, Mutex}, time::{Duration, Instant}};
type M<T> = Arc<Mutex<T>>;

fn frames(p: &Value) -> Vec<(String, Frame)> {
    let grid = |g: &Value| Grid { w: g["w"].as_u64().unwrap() as u32, h: g["h"].as_u64().unwrap() as u32, data: g["data"].as_array().unwrap().iter().map(|x| x.as_u64().unwrap() as u8).collect() };
    p.as_object().unwrap().iter().map(|(k, f)| (k.clone(), Frame { device: Some(grid(&f["device"])), subs: f["subs"].as_object().unwrap().iter().map(|(k, g)| (k.clone(), grid(g))).collect(), channels: vec![] })).collect()
}
fn compare(name: &str, w: &[String], g: &[String]) -> usize {
    if w == g { println!("  igual      {name} ({})", w.len()); return 0; }
    let k = (0..w.len().max(g.len())).find(|&i| w.get(i) != g.get(i)).unwrap();
    println!("  DIFERENTE  {name}: original {} x rust {}, posição {k}\n      original {:?}\n      rust     {:?}", w.len(), g.len(), w.get(k), g.get(k));
    1
}
fn listen(conn: &std::path::Path, hello: M<String>, sock: M<Option<TcpStream>>, got: M<Vec<String>>) -> TcpListener {
    let l = TcpListener::bind("127.0.0.1:0").unwrap();
    std::fs::write(conn, json!({ "port": l.local_addr().unwrap().port(), "token": "abc" }).to_string()).unwrap();
    let a = l.try_clone().unwrap();
    std::thread::spawn(move || for s in a.incoming() {
        let Ok(mut s) = s else { return };
        *sock.lock().unwrap() = Some(s.try_clone().unwrap());
        let (hello, got) = (hello.clone(), got.clone());
        std::thread::spawn(move || for l in BufReader::new(s.try_clone().unwrap()).lines().map_while(Result::ok) { let auto = !l.contains("\"colors\""); got.lock().unwrap().push(l); if auto { let _ = s.write_all(hello.lock().unwrap().as_bytes()); } });
    });
    l
}
fn main() {
    let a: Vec<String> = std::env::args().collect();
    let v: Value = serde_json::from_str(&std::fs::read_to_string(&a[1]).unwrap()).unwrap();
    let conn = std::path::Path::new(&a[1]).with_file_name(format!("rust-{}.json", std::process::id()));
    let (msgs, got, hello, sock) = (M::<Vec<Value>>::default(), M::<Vec<String>>::default(), M::<String>::default(), M::<Option<TcpStream>>::default());
    let m = msgs.clone();
    let e = Engine::start(a[2].clone().into(), None, Arc::new(move |t: &str, p: Value| m.lock().unwrap().push(json!({ "type": t, "payload": p }))));
    let mut server = None;
    let mut at = Instant::now();
    for s in v["steps"].as_array().unwrap() {
        if let Some(t) = s["mark"].as_str() { got.lock().unwrap().push(format!("#{t}")); continue; }
        match s["act"].as_str() {
            Some("listen") => server = Some(listen(&conn, hello.clone(), sock.clone(), got.clone())),
            Some("hello") => *hello.lock().unwrap() = s["arg"].as_str().unwrap().into(),
            Some("say") => sock.lock().unwrap().as_mut().unwrap().write_all(s["arg"].as_str().unwrap().as_bytes()).unwrap(),
            Some("drop") => { std::fs::remove_file(&conn).unwrap(); drop(server.take()); sock.lock().unwrap().take().unwrap().shutdown(Shutdown::Both).unwrap(); }
            _ => { let mut p = s["payload"].clone(); if p["ram"].is_object() { p["ram"]["connFile"] = conn.to_string_lossy().into(); } if s["type"] == "frame" { e.frames(frames(&p)); } else { e.send(s["type"].as_str().unwrap(), p); } }
        }
        at += Duration::from_secs_f64(s["ms"].as_f64().unwrap() / 1000.0);
        while let Some(d) = at.checked_duration_since(Instant::now()).filter(|d| !d.is_zero()) { if d.as_millis() > 20 { std::thread::sleep(d - Duration::from_millis(17)); } else { std::hint::spin_loop(); } }
    }
    let _ = std::fs::remove_file(&conn);
    let text = |v: &Value| v.as_array().unwrap().iter().map(|x| x.as_str().unwrap().to_string()).collect::<Vec<_>>();
    let (want, got) = (text(&v["got"]), got.lock().unwrap().clone());
    if a[1].ends_with("ritmo.json") {
        let count = |l: &[String]| { let mut o: Vec<(String, [usize; 4])> = vec![]; for x in l { if let Some(t) = x.strip_prefix('#') { o.push((t.into(), [0; 4])); } else if let Some(c) = o.last_mut() { for (i, k) in ["\"addr\":25,", "\"addr\":27,", "\"addr\":112,", "\"addr\":106,"].iter().enumerate() { c.1[i] += usize::from(x.contains(k)); } } } o };
        for (w, g) in count(&want).iter().zip(count(&got)) { println!("{}: gravações em 6 s [pente, pente, ENE, placa] original {:?} · rust {:?}", w.0, w.1, g.1); }
        return;
    }
    let mut bad = 0;
    for addr in ["", "\"addr\":25,", "\"addr\":27,", "\"addr\":112,", "\"addr\":24,", "\"addr\":106,"] {
        let f = |l: &[String]| l.iter().filter(|x| if addr.is_empty() { !x.contains("colors") } else { x.contains(addr) }).cloned().collect::<Vec<_>>();
        bad += compare(if addr.is_empty() { "comandos ao auxiliar" } else { addr }, &f(&want), &f(&got));
    }
    let got = msgs.lock().unwrap().clone();
    for t in ["ram", "devices", "device", "log", "logs", "hardwareSaveResult", "error", "stopped"] {
        let pick = |l: &[Value]| { let mut o: Vec<String> = l.iter().filter(|m| m["type"] == t).map(|m| m["payload"].to_string()).collect(); if t == "devices" { o.dedup(); } o };
        bad += compare(t, &pick(v["msgs"].as_array().unwrap()), &pick(&got));
    }
    println!("{}", if bad == 0 { "TUDO IGUAL".into() } else { format!("{bad} partes diferentes") });
}
