//! Lista o USB de verdade (só leitura), mede as pausas e o custo de um quadro com aparelhos simulados mudos.
use alado::engine::{hid::{Api, Device, Endpoint, Hidapi}, plugin::{host::{Frame, Grid}, io::sleep}, Engine};
use serde_json::{json, Value};
use std::{sync::{atomic::{AtomicU64, Ordering}, Arc, Mutex}, time::{Duration, Instant}};
struct Mute(Vec<Endpoint>, Arc<AtomicU64>);
struct Null(Arc<AtomicU64>);
impl Api for Mute { fn list(&self) -> Result<Vec<Endpoint>, String> { Ok(self.0.clone()) } fn open(&self, _: &str) -> Result<Box<dyn Device>, String> { Ok(Box::new(Null(self.1.clone()))) } }
impl Device for Null {
    fn write(&mut self, b: &[u8]) -> Result<usize, String> { self.0.fetch_add(1, Ordering::Relaxed); Ok(b.len()) }
    fn read(&mut self, _: i32) -> Result<Vec<u8>, String> { Ok(vec![]) }
    fn send_feature(&mut self, b: &[u8]) -> Result<usize, String> { self.write(b) }
    fn get_feature(&mut self, _: u8, _: usize) -> Result<Vec<u8>, String> { Ok(vec![]) }
}
fn main() {
    let a: Vec<String> = std::env::args().collect();
    let t = Instant::now();
    let real = Hidapi.list().unwrap();
    println!("lista USB: {} interfaces em {:?}", real.len(), t.elapsed());
    std::fs::write(&a[1], Value::Array(real.iter().map(Endpoint::json).collect()).to_string()).unwrap();
    for ms in [1.0, 2.0, 5.0, 13.0, 20.0] {
        let mut v: Vec<f64> = (0..30).map(|_| { let t = Instant::now(); sleep(ms); t.elapsed().as_secs_f64() * 1000.0 }).collect();
        v.sort_by(f64::total_cmp);
        println!("pausa {ms}: mediana {:.2} min {:.2} max {:.2}", v[15], v[0], v[29]);
    }
    let ep = |p: &str, v, d, itf, up| Endpoint { path: p.into(), vendor_id: v, product_id: d, interface: itf, usage: 1, usage_page: up, ..Default::default() };
    let n = Arc::new(AtomicU64::new(0));
    let devs = Arc::new(Mutex::new(Value::Null));
    let d = devs.clone();
    let e = Engine::start(a[2].clone().into(), Some(Arc::new(Mute(vec![ep("a", 0x0B05, 0x19AF, 2, 0xff72), ep("w", 0x31E3, 0x1310, 2, 0xff55)], n.clone()))), Arc::new(move |t: &str, p: Value| if t == "devices" { *d.lock().unwrap() = p }));
    e.send("init", json!({ "systemInfo": {}, "pluginFolders": [a[3]], "language": "pt-BR" }));
    std::thread::sleep(Duration::from_millis(1000));
    let list = devs.lock().unwrap().clone();
    let (mem, cpu) = usage();
    let (t, frames) = (Instant::now(), 300u32);
    for k in 0..frames {
        let fs = list.as_array().unwrap().iter().map(|d| {
            let s = &d["descriptor"]; let (w, h) = (s["size"][0].as_u64().unwrap_or(1) as u32, s["size"][1].as_u64().unwrap_or(1) as u32);
            (d["id"].as_str().unwrap().to_string(), Frame { device: Some(Grid { w, h, data: (0..w * h * 3).map(|i| (i * 7 + k * 3) as u8).collect() }), subs: vec![], channels: s["channels"].as_array().map(|c| c.iter().map(|c| (c["name"].as_str().unwrap().to_string(), (0..360).map(|i| (i + k) as u8).collect())).collect()).unwrap_or_default() })
        }).collect();
        e.frames(fs);
        std::thread::sleep(Duration::from_millis(30));
    }
    let (mem2, cpu2) = usage();
    println!("{} aparelhos, {frames} quadros em {:.1} s, {} escritas: CPU {:.3} ms por quadro, memória privada {mem:.1} → {mem2:.1} MB", list.as_array().unwrap().len(), t.elapsed().as_secs_f64(), n.load(Ordering::Relaxed), (cpu2 - cpu) / f64::from(frames));
    let c = usage().1; std::thread::sleep(Duration::from_secs(6)); println!("parado por 6 s: {:.1} ms de CPU", usage().1 - c);
}
/// (memória privada em MB, CPU em ms) deste processo.
fn usage() -> (f64, f64) {
    use windows::Win32::{Foundation::FILETIME, System::{ProcessStatus::{K32GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS, PROCESS_MEMORY_COUNTERS_EX}, Threading::{GetCurrentProcess, GetProcessTimes}}};
    unsafe {
        let mut m = PROCESS_MEMORY_COUNTERS_EX::default();
        let size = size_of::<PROCESS_MEMORY_COUNTERS_EX>() as u32;
        let _ = K32GetProcessMemoryInfo(GetCurrentProcess(), &mut m as *mut _ as *mut PROCESS_MEMORY_COUNTERS, size);
        let mut f = [FILETIME::default(); 4];
        let [a, b, c, d] = &mut f;
        let _ = GetProcessTimes(GetCurrentProcess(), a, b, c, d);
        let ms = |t: &FILETIME| ((u64::from(t.dwHighDateTime) << 32) | u64::from(t.dwLowDateTime)) as f64 / 10_000.0;
        (m.PrivateUsage as f64 / 1048576.0, ms(&f[2]) + ms(&f[3]))
    }
}
