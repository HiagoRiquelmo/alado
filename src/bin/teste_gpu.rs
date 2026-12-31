//! Repete no motor em Rust os roteiros de placas de vídeo e WLED gravados do original (testes/gpu/motor.cjs), com as mesmas DLLs
//! falsas. uso: teste_gpu <cenário.json> <pasta das DLLs falsas> <locales>
use alado::engine::{gpu::Libs, plugin::host::{Frame, Grid}, Engine};
use serde_json::{json, Value};
use std::{collections::BTreeMap, ffi::CString, io::{BufRead, BufReader, Read, Write}, net::{TcpListener, UdpSocket}, path::Path, sync::{Arc, Mutex}, time::{Duration, Instant}};
use windows::{core::{s, HSTRING}, Win32::System::LibraryLoader::{GetProcAddress, LoadLibraryW}};
type M<T> = Arc<Mutex<T>>;

fn frames(p: &Value) -> Vec<(String, Frame)> {
    let grid = |g: &Value| Grid { w: g["w"].as_u64().unwrap() as u32, h: g["h"].as_u64().unwrap() as u32, data: g["data"].as_array().unwrap().iter().map(|x| x.as_u64().unwrap() as u8).collect() };
    p.as_object().unwrap().iter().map(|(k, f)| (k.clone(), Frame { device: Some(grid(&f["device"])), ..Frame::default() })).collect()
}
fn compare(name: &str, w: &[String], g: &[String]) -> usize {
    if w == g { return 0; }
    let k = (0..w.len().max(g.len())).find(|&i| w.get(i) != g.get(i)).unwrap();
    let cut = |x: Option<&String>| x.map(|x| x.chars().take(400).collect::<String>());
    println!("  DIFERENTE  {name}: original {} x rust {}, posição {k}\n      original {:?}\n      rust     {:?}", w.len(), g.len(), cut(w.get(k)), cut(g.get(k)));
    1
}
/// Fitas e API do WLED, só em endereços locais.
fn network(udp: M<Vec<String>>, web: M<Vec<String>>, answers: M<Vec<String>>) {
    for ip in ["127.0.0.1", "127.0.0.3", "127.0.0.5"] {
        let (s, udp) = (UdpSocket::bind((ip, 21324)).unwrap(), udp.clone());
        std::thread::spawn(move || { let mut b = [0; 2048]; while let Ok(n) = s.recv(&mut b) { udp.lock().unwrap().push(format!("{ip} {}", b[..n].iter().map(|x| format!("{x:02x}")).collect::<String>())); } });
    }
    let l = TcpListener::bind("127.0.0.1:80").unwrap();
    std::thread::spawn(move || for s in l.incoming().flatten() {
        let (web, answers) = (web.clone(), answers.clone());
        std::thread::spawn(move || {
            let (mut out, mut r) = (s.try_clone().unwrap(), BufReader::new(s));
            loop {
                let (mut first, mut kind, mut len) = (String::new(), "-".to_string(), 0);
                if r.read_line(&mut first).unwrap_or(0) == 0 { return; }
                loop { let mut h = String::new(); if r.read_line(&mut h).unwrap_or(0) <= 2 { break; } let (k, v) = h.trim().split_once(": ").unwrap(); match k.to_lowercase().as_str() { "content-type" => kind = v.into(), "content-length" => len = v.parse().unwrap(), _ => {} } }
                let mut b = vec![0; len]; r.read_exact(&mut b).unwrap();
                web.lock().unwrap().push(format!("{} {kind} {}", first.trim().trim_end_matches(" HTTP/1.1"), String::from_utf8(b).unwrap()));
                let a = answers.lock().unwrap().remove(0);
                match a.as_str() { "trava" => std::thread::sleep(Duration::from_secs(9)), "fecha" => { let _ = out.shutdown(std::net::Shutdown::Both); return; } "204" => out.write_all(b"HTTP/1.1 204 X\r\n\r\n").unwrap(), a => { let _ = out.write_all(format!("HTTP/1.1 {a} X\r\n{}Content-Length: 16\r\n\r\n{{\"success\":true}}", if a == "302" { "Location: /json/outro\r\n" } else { "" }).as_bytes()); } }
            }
        });
    });
}
fn main() {
    let a: Vec<String> = std::env::args().collect();
    let (file, scene) = (Path::new(&a[1]), Path::new(&a[1]).file_stem().unwrap().to_string_lossy().into_owned());
    let v: Value = serde_json::from_str(&std::fs::read_to_string(file).unwrap()).unwrap();
    let dll = std::path::absolute(&a[2]).unwrap().join(if scene == "antigo" { "falso_antigo.dll" } else { "falso.dll" });
    let (cmd, take): (unsafe extern "C" fn(*const i8), unsafe extern "C" fn(*mut u8, i32) -> i32) = unsafe {
        let l = LoadLibraryW(&HSTRING::from(dll.as_path())).unwrap();
        (std::mem::transmute::<unsafe extern "system" fn() -> isize, unsafe extern "C" fn(*const i8)>(GetProcAddress(l, s!("sim_cmd")).unwrap()), std::mem::transmute::<unsafe extern "system" fn() -> isize, unsafe extern "C" fn(*mut u8, i32) -> i32>(GetProcAddress(l, s!("sim_take")).unwrap()))
    };
    let dir = file.with_file_name(format!("rust-{scene}"));
    let _ = std::fs::remove_dir_all(&dir);
    alado::base::log::start(&dir);
    let (msgs, udp, web, answers) = (M::<Vec<Value>>::default(), M::<Vec<String>>::default(), M::<Vec<String>>::default(), M::<Vec<String>>::default());
    if scene == "wled" || scene == "ritmo" { network(udp.clone(), web.clone(), answers.clone()); }
    let m = msgs.clone();
    let lib = if scene == "semdriver" { dir.join("nao-existe.dll") } else { dll };
    let e = Engine::start_with(a[3].clone().into(), None, Libs { nvapi: lib.clone(), adl: lib }, Arc::new(move |t: &str, p: Value| m.lock().unwrap().push(json!({ "type": t, "payload": p }))));
    let mut at = Instant::now();
    for s in v["steps"].as_array().unwrap() {
        if let Some(t) = s["mark"].as_str() { udp.lock().unwrap().push(format!("#{t}")); }
        if let Some(c) = s["sim"].as_str() { if !c.is_empty() { let c = CString::new(c).unwrap(); unsafe { cmd(c.as_ptr().cast()) } } }
        else if s["act"] == "web" { *answers.lock().unwrap() = s["arg"].as_array().unwrap().iter().map(|x| x.as_str().unwrap().into()).collect(); }
        else if s["type"] == "frame" { e.frames(frames(&s["payload"])); } else { e.send(s["type"].as_str().unwrap(), s["payload"].clone()); }
        at += Duration::from_secs_f64(s["ms"].as_f64().unwrap() / 1000.0);
        while let Some(d) = at.checked_duration_since(Instant::now()).filter(|d| !d.is_zero()) { if d.as_millis() > 20 { std::thread::sleep(d - Duration::from_millis(17)); } else { std::hint::spin_loop(); } }
    }
    let (mut buf, mut calls) = (vec![0u8; 1 << 20], String::new());
    loop { let n = unsafe { take(buf.as_mut_ptr(), 1 << 20) }; if n == 0 { break; } calls += &String::from_utf8_lossy(&buf[..n as usize]); }
    let calls: Vec<String> = calls.lines().map(String::from).collect();
    let text = |v: &Value| v.as_array().unwrap().iter().map(|x| x.as_str().unwrap().to_string()).collect::<Vec<_>>();
    let (want, udp, web) = (text(&v["calls"]), udp.lock().unwrap().clone(), web.lock().unwrap().clone());
    if scene == "ritmo" {
        for t in ["30", "60"] {
            let part = |l: &[String], keys: &[&str]| { let from = l.iter().position(|x| *x == format!("#{t}")).unwrap() + 1; let l: Vec<_> = l[from..].iter().take_while(|x| !x.starts_with('#')).collect(); keys.iter().map(|k| l.iter().filter(|x| x.starts_with(k)).count()).collect::<Vec<_>>() };
            let k = ["i2c0", "i2c1", "i2c2", "nv0 set"];
            println!("{t} quadros/s por 8 s: chamadas [Sapphire, Red Devil, ENE, NVIDIA] original {:?} · rust {:?} | pacotes WLED {:?} · {:?}", part(&want, &k), part(&calls, &k), part(&text(&v["udp"]), &["127"]), part(&udp, &["127"]));
        }
        return;
    }
    // cada placa tem a sua fila: a ordem que vale é a de dentro dela
    let split = |l: &[String]| { let mut o: BTreeMap<String, Vec<String>> = BTreeMap::new(); for x in l { o.entry(x.split(' ').next().unwrap_or("").into()).or_default().push(x.clone()); } o };
    let mut bad = 0;
    for (name, w, g) in [("driver", &want, &calls), ("pacotes", &text(&v["udp"]), &udp)] {
        let (w, g) = (split(w), split(g));
        for k in w.keys().chain(g.keys().filter(|k| !w.contains_key(*k))) { bad += compare(&format!("{name} {k}"), w.get(k).map_or(&[], |v| v), g.get(k).map_or(&[], |v| v)); }
    }
    bad += compare("pedidos ao WLED", &text(&v["web"]), &web);
    let log: Vec<String> = std::fs::read_to_string(dir.join("logs").join("alado.log")).unwrap_or_default().lines().map(|l| l.split_once("] ").unwrap().1.replacen("[engine] ", "", 1)).collect();
    bad += compare("log", &text(&v["logs"]), &log);
    let got = msgs.lock().unwrap().clone();
    let mut kinds: Vec<String> = v["msgs"].as_array().unwrap().iter().chain(&got).map(|m| m["type"].as_str().unwrap().into()).collect();
    kinds.sort(); kinds.dedup(); kinds.retain(|k| k != "catalog"); // aqui o motor em Rust roda sem USB
    let mut total = 0;
    for t in &kinds {
        let pick = |l: &[Value]| { let mut o: Vec<String> = l.iter().filter(|m| m["type"] == **t).map(|m| m["payload"].to_string()).collect(); if t == "devices" { o.dedup(); } if t == "device" { o.sort_by_key(|x| x.split(',').next().unwrap_or("").to_string()); } o };
        let w = pick(v["msgs"].as_array().unwrap());
        total += w.len();
        bad += compare(t, &w, &pick(&got));
    }
    println!("{scene}: {} chamadas ao driver, {} pacotes, {} pedidos, {total} mensagens: {}", want.len(), udp.len(), web.len(), if bad == 0 { "TUDO IGUAL".into() } else { format!("{bad} partes diferentes") });
}
