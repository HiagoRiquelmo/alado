//! Memórias neste PC. `leitura`: só consulta o Windows, sem tocar no SMBus. `pentes <pasta> <módulos> <locales>`: acende os pentes
//! reais pelo caminho completo (motor → auxiliar elevado → PawnIO); pede a permissão do Windows e não registra tarefa.
use alado::{base::winsys, engine::{plugin::host::{Frame, Grid}, Engine}, smbus::{helper::Board, pawnio::{Real, System}, protocol::{helper_args, paths, probe, task_name}}};
use serde_json::{json, Value};
use std::{path::Path, sync::{Arc, Mutex}, time::{Duration, Instant}};

fn main() {
    let a: Vec<String> = std::env::args().collect();
    if a[1] == "leitura" {
        let b = Board::read();
        let task = winsys::scheduled_task(&task_name("C:\\Users\\Pessoa\\AppData\\Local\\Programs\\Alado\\Alado.exe")).map(|t| json!({ "command": t.0, "arguments": t.1 }));
        println!("{}", json!([winsys::machine_value("SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\PawnIO", "DisplayVersion"), b.manufacturer, b.product, task, winsys::scheduled_task("NaoExiste").map(|t| t.0)]));
        println!("abrir o driver sem permissão: {:?} · SID lido: {}", Real::new().open().map(|_| "abriu").map_err(|e| (e.msg, e.text)), winsys::user_sid().is_some_and(|s| s.starts_with("S-1-5-21-")));
        return;
    }
    let running = winsys::run("tasklist.exe", &["/FI", "IMAGENAME eq Alado.exe", "/FO", "CSV", "/NH"], Duration::from_secs(10)).out;
    if running.to_lowercase().contains("alado.exe") { return println!("RECUSADO: o Alado ou o auxiliar dele está aberto."); }
    let (dir, exe) = (Path::new(&a[2]), std::env::current_exe().unwrap().with_file_name("alado-rust-auxiliar.exe"));
    let p = paths(dir);
    let _ = std::fs::remove_dir_all(dir);
    std::fs::create_dir_all(&p.modules).unwrap();
    if a[1] == "pentes" { for f in ["SmbusPIIX4.bin", "SmbusI801.bin"] { std::fs::copy(Path::new(&a[3]).join(f), p.modules.join(f)).unwrap(); } }
    // ensaio: o mesmo roteiro sem administrador e sem módulos, então sem SMBus
    if a[1] == "ensaio" { std::process::Command::new(&exe).args(helper_args(dir, false, None)).spawn().unwrap(); }
    else if let Err(e) = winsys::elevate(&exe, &helper_args(dir, false, None)) { return println!("permissão: {e}"); }
    let t = Instant::now();
    while !(p.conn.exists() && probe(&p.conn, Duration::from_millis(1500))) { if t.elapsed().as_secs() > 30 { return println!("o auxiliar não respondeu"); } std::thread::sleep(Duration::from_millis(200)); }
    println!("auxiliar de pé em {:.1} s", t.elapsed().as_secs_f64());
    let msgs = Arc::new(Mutex::new(Vec::<(String, Value)>::new()));
    let m = msgs.clone();
    let e = Engine::start(a[4].clone().into(), None, Arc::new(move |t: &str, v: Value| m.lock().unwrap().push((t.into(), v))));
    e.send("init", json!({ "language": "pt-BR", "pluginFolders": [], "virtualDevices": false, "ram": { "enabled": true, "connFile": p.conn } }));
    std::thread::sleep(Duration::from_secs(1));
    let ids: Vec<(String, usize)> = msgs.lock().unwrap().iter().rev().find(|m| m.0 == "devices").map(|m| m.1.as_array().unwrap().iter().map(|d| (d["id"].as_str().unwrap().into(), d["descriptor"]["ledNames"].as_array().unwrap().len())).collect()).unwrap_or_default();
    println!("achados: {ids:?}");
    let show = |f: &dyn Fn(f64) -> [u8; 3]| e.frames(ids.iter().map(|(id, n)| (id.clone(), Frame { device: Some(Grid { w: 1, h: *n as u32, data: (0..*n).flat_map(|k| f(k as f64 / *n as f64)).collect() }), ..Frame::default() })).collect());
    for (name, c) in [("vermelho", [255, 0, 0]), ("verde", [0, 255, 0]), ("azul", [0, 0, 255])] { println!("{name}"); show(&move |_| c); std::thread::sleep(Duration::from_secs(3)); }
    println!("arco-íris andando");
    let t = Instant::now();
    while t.elapsed().as_secs() < 15 {
        let s = t.elapsed().as_secs_f64() / 3.0;
        show(&move |y| { let h = (y + s).fract() * 6.0; [5.0, 3.0, 1.0].map(|k: f64| { let x = (k + h) % 6.0; (255.0 * (1.0 - x.min(4.0 - x).clamp(0.0, 1.0))) as u8 }) });
        std::thread::sleep(Duration::from_millis(33));
    }
    println!("branco em {:.1} s", t.elapsed().as_secs_f64()); show(&|_| [255; 3]); std::thread::sleep(Duration::from_secs(3));
    e.send("shutdown", json!({}));
    std::thread::sleep(Duration::from_secs(1));
    let errors: Vec<String> = msgs.lock().unwrap().iter().filter(|m| m.0 == "device" && m.1["error"].is_string()).map(|m| m.1["error"].to_string()).collect();
    println!("avisos de erro: {} {errors:?}", errors.len());
    println!("--- log do auxiliar\n{}", std::fs::read_to_string(&p.log).unwrap_or_default());
}
