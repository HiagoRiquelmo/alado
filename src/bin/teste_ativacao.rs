//! Ativação das memórias em Rust nos casos gravados do original (testes/smbus/ativacao.cjs), com Windows e internet
//! simulados. uso: teste_ativacao <saída> <locales>
use alado::{app::ram_support::{RamSupport, Sys}, base::i18n::I18n, smbus::protocol::{helper_args, parse_helper_args, task_name, LEGACY_TASK}};
use serde_json::{json, Value};
use std::{fs, path::{Path, PathBuf}, sync::{Arc, Mutex}, time::Duration};

struct Pc { c: Value, exe: PathBuf, dir: PathBuf, res: PathBuf, log: Arc<Mutex<Vec<String>>>, driver: Mutex<Option<String>>, up: Mutex<bool>, zips: Arc<Value> }
impl Pc {
    fn say(&self, s: String) { self.log.lock().unwrap().push(s); }
    fn rise(&self) { *self.up.lock().unwrap() = true; fs::write(self.dir.join("smbus.json"), "{}").unwrap(); }
    fn which(&self, n: &str) -> &'static str { if n == LEGACY_TASK { "antiga" } else { assert_eq!(n, task_name(&self.exe.to_string_lossy())); "própria" } }
    fn on(&self, k: &str) -> bool { alado::base::js::truthy(self.c.get(k)) }
}
impl Sys for Pc {
    fn driver_version(&self) -> Option<String> { self.say("driver?".into()); self.driver.lock().unwrap().clone() }
    fn scheduled_task(&self, n: &str) -> Option<(String, String)> {
        let w = self.which(n); self.say(format!("tarefa? {w}"));
        let t = self.c.get(if w == "antiga" { "legacy" } else { "task" })?;
        Some((t["exe"].as_str().map_or(self.exe.to_string_lossy().into(), String::from), format!("\"--smbus-helper\" \"--data-dir={}\"", t["dir"].as_str().map_or(self.dir.to_string_lossy().to_uppercase(), String::from))))
    }
    fn schtasks(&self, a: &[&str]) -> bool {
        let mut v = a.to_vec(); v[2] = self.which(a[2]); self.say(format!("schtasks {}", v.join(" ")));
        if a[0] == "/Run" && self.on("run") { if self.c["run"] == "sobe" { self.rise(); } return true; }
        a[0] == "/Delete" && self.on("del")
    }
    fn elevate(&self, exe: &Path, a: &[String]) -> Result<(), String> {
        let name = exe.file_name().unwrap().to_string_lossy().replace(&*self.exe.file_name().unwrap().to_string_lossy(), "APP");
        self.say(format!("eleva {name} {}", a.join(" ").replace(&*self.dir.to_string_lossy(), "DADOS").replace(&*self.res.to_string_lossy(), "RES").replace(&task_name(&self.exe.to_string_lossy()), "própria")));
        match self.c["uac"].as_str() { Some("recusa") => return Err("cancelled".into()), Some("erro") => return Err("ShellExecute 2".into()), Some("sobe") => { self.driver.lock().unwrap().get_or_insert("2.2".into()); self.rise(); } _ => {} }
        Ok(())
    }
    fn install(&self, _: &Path) -> Result<(), String> {
        self.say("instala".into());
        if let Some(e) = self.c["inst"].as_str() { return Err(if e == "vazio" { String::new() } else { e.into() }); }
        *self.driver.lock().unwrap() = self.c.get("instVer").map_or(Some("2.3".into()), |v| v.as_str().map(String::from));
        Ok(())
    }
    fn probe(&self, _: &Path) -> bool { let u = *self.up.lock().unwrap(); self.say(format!("sonda {u}")); u }
    fn sleep(&self, _: Duration) { std::thread::sleep(Duration::from_millis(500)) }
    fn fetch(&self, url: &str, accept: Option<&str>) -> Result<(u16, Vec<u8>), String> {
        self.say(format!("baixa {url} {}", accept.unwrap_or("-")));
        if self.on("offline") { return Err("sem internet".into()); }
        let m = url.contains("Modules");
        let body = if url.starts_with("https://api.") {
            let assets = if self.on("noAsset") { json!([{ "name": "x.txt" }]) } else { json!([{ "name": "fonte.txt", "browser_download_url": "u0" }, { "name": if m { "Tudo.ZIP" } else { "PawnIO_setup.exe" }, "browser_download_url": format!("https://baixar/{}", if m { "Modules" } else { "Setup" }) }]) };
            json!({ "tag_name": "v9", "assets": assets }).to_string().into_bytes()
        } else if m { self.zips[self.c["zip"].as_str().unwrap_or("good")].as_array().unwrap().iter().map(|b| b.as_u64().unwrap() as u8).collect() } else { b"MZ".to_vec() };
        Ok((self.c["http"].as_u64().unwrap_or(200) as u16, body))
    }
}
fn files(d: &Path) -> Value {
    let mut v: Vec<String> = fs::read_dir(d).map(|r| r.flatten().map(|e| format!("{}={}", e.file_name().to_string_lossy(), String::from_utf8_lossy(&fs::read(e.path()).unwrap()).chars().take(60).collect::<String>())).collect()).unwrap_or_default();
    v.sort(); json!(v)
}
fn main() {
    let a: Vec<String> = std::env::args().collect();
    let v: Value = serde_json::from_str(&fs::read_to_string(format!("{}/casos.json", a[1])).unwrap()).unwrap();
    let (root, zips, exe) = (std::path::absolute(&a[1]).unwrap().join("rust"), Arc::new(v["zips"].clone()), std::env::current_exe().unwrap());
    let _ = fs::remove_dir_all(&root);
    let jobs: Vec<_> = v["cases"].as_array().unwrap().iter().zip(v["results"].as_array().unwrap()).enumerate().map(|(i, (c, want))| {
        let (c, want, zips, exe, root, locales) = (c.clone(), want.clone(), zips.clone(), exe.clone(), root.clone(), PathBuf::from(&a[2]));
        std::thread::spawn(move || {
            let (dir, res, log) = (root.join(i.to_string()), root.join(format!("{i}-res")), Arc::new(Mutex::new(vec![])));
            let (mods, b) = (dir.join("pawnio").join("modules"), res.join("pawnio"));
            fs::create_dir_all(&dir).unwrap(); fs::create_dir_all(&res).unwrap();
            let pc = Pc { exe: exe.clone(), dir: dir.clone(), res: res.clone(), log: log.clone(), driver: Mutex::new((c["driver"] == 1).then(|| "2.2".into())), up: Mutex::new(false), zips, c: c.clone() };
            if pc.on("mods") || pc.on("old") { fs::create_dir_all(&mods).unwrap(); fs::write(mods.join("SmbusPIIX4.bin"), "velho").unwrap(); }
            if pc.on("bundle") { fs::create_dir_all(b.join("modules")).unwrap(); for f in ["SmbusPIIX4.bin", "SmbusI801.bin", "VERSION.txt"] { fs::write(b.join("modules").join(f), format!("embutido {f}")).unwrap(); } fs::write(b.join("PawnIO_setup.exe"), "MZ").unwrap(); }
            if pc.on("up") { pc.rise(); } if pc.on("dead") { fs::write(dir.join("smbus.json"), "{}").unwrap(); }
            let l = log.clone();
            let r = RamSupport::new(Box::new(pc), I18n::new(&locales, "pt-BR"), exe, dir.clone(), res, Box::new(move |s| l.lock().unwrap().push(format!("estado {s}"))));
            let what = c["what"].as_str().unwrap();
            let value = match what {
                "enable" => { let e = r.enable(); if e.ok { json!({ "ok": true }) } else { json!({ "ok": false, "error": e.error, "restart": e.restart }) } }
                "resume" => r.resume_helper().into(),
                "preinstall" => match r.preinstall(&b) { Ok(()) => json!({ "ok": true }), Err(e) => json!({ "ok": false, "error": e }) },
                "status" => { let s = r.status(); log.lock().unwrap().sort(); s }
                _ => { r.remove_task(); Value::Null }
            };
            let got = json!({ "value": value, "log": *log.lock().unwrap(), "files": files(&mods), "conn": dir.join("smbus.json").exists() });
            // esperas longas: a contagem exata de sondas depende do relógio
            let squeeze = |v: &Value| { let mut v = v.clone(); let mut l: Vec<Value> = v["log"].as_array().unwrap().clone(); l.dedup(); for x in &mut l { *x = x.as_str().unwrap().replace("electron.exe", "APP").into(); } v["log"] = l.into(); v };
            let (w, g) = (squeeze(&want), squeeze(&got));
            if w != g { println!("DIFERENTE {i} {c}\n   original {w}\n   rust     {g}"); }
            usize::from(w != g)
        })
    }).collect();
    let n = jobs.len();
    let bad: usize = jobs.into_iter().map(|j| j.join().unwrap_or(1)).sum();
    println!("{n} casos de ativação, {bad} diferentes");
    let mut bad = 0;
    for x in v["pure"]["args"].as_array().unwrap() {
        let args: Vec<String> = x["a"].as_array().unwrap().iter().map(|s| s.as_str().unwrap().into()).collect();
        let r = parse_helper_args(&args, Path::new("X")).map_or(Value::Null, |r| json!({ "dataDir": r.data_dir, "register": r.register, "installDriver": r.install_driver, "taskArgs": r.task_args }));
        if r != x["r"] { bad += 1; println!("DIFERENTE {args:?}: {} x {r}", x["r"]); }
    }
    for x in v["pure"]["names"].as_array().unwrap() { let r = task_name(x[0].as_str().unwrap()); if x[1] != r { bad += 1; println!("DIFERENTE nome {x} x {r}"); } }
    let h = json!([helper_args(Path::new("D:\\d"), true, Some(Path::new("C:\\p.exe"))), helper_args(Path::new("D:\\d"), false, None)]);
    if h != v["pure"]["helperArgs"] { bad += 1; println!("DIFERENTE {h}"); }
    println!("linha de comando e nome da tarefa: {bad} diferentes");
}
