//! Log em disco (logs/alado.log). No máximo dois arquivos de ~512 KB: passou disso, o atual vira .1.
use super::clock;
use std::{fs, io::Write, path::{Path, PathBuf}, sync::Mutex};
const LOG_MAX: u64 = 512 * 1024;
struct Log { file: PathBuf, size: u64 }
static LOG: Mutex<Option<Log>> = Mutex::new(None);

pub fn start(data_dir: &Path) {
    let file = data_dir.join("logs").join("alado.log");
    let _ = fs::create_dir_all(data_dir.join("logs"));
    let size = fs::metadata(&file).map(|m| m.len()).unwrap_or(0);
    *LOG.lock().unwrap_or_else(|e| e.into_inner()) = Some(Log { file, size });
}

pub fn write(level: &str, text: &str) {
    let line = format!("[{}] {level} {text}\n", clock::iso(clock::now_ms()));
    if cfg!(debug_assertions) { eprint!("{line}"); }
    let mut g = LOG.lock().unwrap_or_else(|e| e.into_inner());
    let Some(l) = g.as_mut() else { return };
    if l.size > LOG_MAX {
        l.size = 0;
        let mut old = l.file.clone().into_os_string();
        old.push(".1");
        if fs::rename(&l.file, old).is_err() { return; }
    }
    if fs::OpenOptions::new().create(true).append(true).open(&l.file).and_then(|mut f| f.write_all(line.as_bytes())).is_ok() { l.size += line.len() as u64; }
}

#[macro_export]
macro_rules! log { ($($a:tt)*) => { $crate::base::log::write("log", &format!($($a)*)) } }
#[macro_export]
macro_rules! warn { ($($a:tt)*) => { $crate::base::log::write("warn", &format!($($a)*)) } }
#[macro_export]
macro_rules! error { ($($a:tt)*) => { $crate::base::log::write("error", &format!($($a)*)) } }
