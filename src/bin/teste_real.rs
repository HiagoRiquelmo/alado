//! Teste nos aparelhos de verdade: só a placa ASUS e o teclado Wooting. Muda as luzes por ~1 min e fecha como o app.
//! Não roda com o Alado aberto nem sem o efeito salvo da placa. uso: teste_real <config.json> <locales> <plugins> <pasta de saída>
use alado::{base::files, engine::{hid::{Api, Device, Endpoint, Hidapi}, plugin::host::{Frame, Grid}, Engine}};
use serde_json::{json, Value};
use std::{path::{Path, PathBuf}, sync::{Arc, Mutex}, time::{Duration, Instant}};

const ONLY: [(u16, u16); 2] = [(0x0B05, 0x19AF), (0x31E3, 0x1310)];
#[derive(Default)]
struct Stat { writes: u32, errors: Vec<String>, ms: Vec<f64> }
type Stats = Arc<Mutex<[Stat; 2]>>;
struct Real(Stats);
struct Dev(Box<dyn Device>, usize, Stats);
fn which(path: &str) -> usize { usize::from(path.to_lowercase().contains("vid_31e3")) }
impl Api for Real {
    fn list(&self) -> Result<Vec<Endpoint>, String> { Ok(Hidapi.list()?.into_iter().filter(|e| ONLY.contains(&(e.vendor_id, e.product_id))).collect()) }
    fn open(&self, p: &str) -> Result<Box<dyn Device>, String> { Ok(Box::new(Dev(Hidapi.open(p)?, which(p), self.0.clone()))) }
}
impl Dev {
    fn note<T>(&self, t: Instant, r: Result<T, String>) -> Result<T, String> {
        let mut g = self.2.lock().unwrap();
        g[self.1].writes += 1; g[self.1].ms.push(t.elapsed().as_secs_f64() * 1000.0);
        if let Err(e) = &r { g[self.1].errors.push(e.clone()); }
        r
    }
}
impl Device for Dev {
    fn write(&mut self, b: &[u8]) -> Result<usize, String> { let t = Instant::now(); let r = self.0.write(b); self.note(t, r) }
    fn read(&mut self, ms: i32) -> Result<Vec<u8>, String> { self.0.read(ms) }
    fn send_feature(&mut self, b: &[u8]) -> Result<usize, String> { let t = Instant::now(); let r = self.0.send_feature(b); self.note(t, r) }
    fn get_feature(&mut self, id: u8, n: usize) -> Result<Vec<u8>, String> { self.0.get_feature(id, n) }
}
fn alado_open() -> bool { std::process::Command::new("tasklist").args(["/FI", "IMAGENAME eq Alado.exe", "/NH"]).output().map_or(true, |o| String::from_utf8_lossy(&o.stdout).contains("Alado.exe")) }
fn wheel(h: f64) -> [u8; 3] { [0.0, 2.0, 4.0].map(|k| ((((h * 6.0 + k) % 6.0 - 3.0).abs() - 1.0).clamp(0.0, 1.0) * 255.0) as u8) }

fn main() {
    let a: Vec<String> = std::env::args().collect();
    if alado_open() { println!("PARADO: o Alado está aberto. Nada foi enviado aos aparelhos."); std::process::exit(2); }
    let cfg: Value = serde_json::from_str(&files::read_text(Path::new(&a[1])).unwrap()).unwrap();
    let asus = cfg["devices"].as_object().unwrap().iter().find(|d| d.0.starts_with("0b05:19af")).map(|d| d.1.clone()).unwrap_or_default();
    let plan: Value = serde_json::from_str(asus["params"]["savedPlan"].as_str().unwrap_or("")).unwrap_or_default();
    if asus["params"]["shutdownMode"] != "Gravado no dispositivo" || !plan["colors"].is_array() { println!("PARADO: sem efeito salvo da placa nas configurações, o fechamento gravaria outra coisa. Nada foi enviado."); std::process::exit(3); }
    println!("efeito salvo da placa: {plan}");
    let out = PathBuf::from(&a[4]); std::fs::create_dir_all(&out).unwrap();
    let (stats, devs, logs): (Stats, _, _) = (Default::default(), Arc::new(Mutex::new(Value::Null)), Arc::new(Mutex::new(Vec::<String>::new())));
    let (d, l) = (devs.clone(), logs.clone());
    let e = Engine::start(a[2].clone().into(), Some(Arc::new(Real(stats.clone()))), Arc::new(move |t: &str, p: Value| match t {
        "devices" => *d.lock().unwrap() = p,
        "log" => l.lock().unwrap().push(format!("{} {}: {}", p["id"].as_str().unwrap_or(""), p["line"]["level"].as_str().unwrap_or(""), p["line"]["msg"].as_str().unwrap_or(""))),
        "stopped" => l.lock().unwrap().push("motor parado".into()),
        _ => {}
    }));
    e.send("init", json!({ "deviceSettings": cfg["devices"], "systemInfo": { "motherboard": "ROG STRIX B850-F GAMING WIFI" }, "cachePath": out.join("plugin-cache.json"), "shutdownLog": out.join("shutdown-log.txt"), "language": "pt-BR", "pluginFolders": [a[3]], "virtualDevices": false }));
    std::thread::sleep(Duration::from_secs(2));
    let list = devs.lock().unwrap().clone();
    for d in list.as_array().unwrap() { println!("{} · {} · {}", d["descriptor"]["name"], d["status"], d["error"]); }
    let play = |secs: f64, name: &str, color: &dyn Fn(f64, f64) -> [u8; 3]| {
        println!("{name} ({secs} s)");
        let t = Instant::now();
        while t.elapsed().as_secs_f64() < secs {
            let now = t.elapsed().as_secs_f64();
            e.frames(list.as_array().unwrap().iter().map(|d| {
                let s = &d["descriptor"];
                let line = |n: u32, w: u32| (0..n).flat_map(|i| color(f64::from(i % w) / f64::from(w), now)).collect::<Vec<u8>>();
                let g = |s: &Value| { let (w, h) = (s["size"][0].as_u64().unwrap_or(1) as u32, s["size"][1].as_u64().unwrap_or(1) as u32); Grid { w, h, data: line(w * h, w) } };
                let id = d["id"].as_str().unwrap();
                let leds = |ch: &str| cfg["devices"][id]["channels"][ch].as_array().map_or(0, |c| c.iter().map(|x| x["LedCount"].as_u64().unwrap_or(0)).sum::<u64>()) as u32;
                (id.to_string(), Frame { device: Some(g(s)),
                    subs: s["subdevices"].as_array().into_iter().flatten().map(|x| (x["name"].as_str().unwrap().to_string(), g(x))).collect(),
                    channels: s["channels"].as_array().into_iter().flatten().map(|c| { let n = c["name"].as_str().unwrap(); let k = leds(n); (n.to_string(), line(k, k.max(1))) }).collect() })
            }).collect());
            std::thread::sleep(Duration::from_millis(33));
        }
    };
    play(6.0, "vermelho", &|_, _| [255, 0, 0]);
    play(6.0, "verde", &|_, _| [0, 255, 0]);
    play(6.0, "azul", &|_, _| [0, 0, 255]);
    play(16.0, "arco-íris andando", &|x, t| wheel((x + t / 4.0) % 1.0));
    println!("busca de aparelhos no meio do uso"); e.send("rescan", json!({})); std::thread::sleep(Duration::from_millis(1500));
    play(6.0, "branco", &|_, _| [160, 160, 160]);
    println!("fechando como o app"); e.send("shutdown", json!({ "suspending": false })); std::thread::sleep(Duration::from_secs(2));
    for (n, s) in ["ASUS", "Wooting"].iter().zip(stats.lock().unwrap().iter_mut()) {
        s.ms.sort_by(f64::total_cmp);
        let q = |p: f64| s.ms.get((s.ms.len() as f64 * p) as usize).copied().unwrap_or(0.0);
        println!("{n}: {} envios, {} erros, por envio mediana {:.2} ms, p99 {:.2} ms", s.writes, s.errors.len(), q(0.5), q(0.99));
        for e in s.errors.iter().take(5) { println!("  {e}"); }
    }
    println!("--- log\n{}", logs.lock().unwrap().join("\n"));
}
