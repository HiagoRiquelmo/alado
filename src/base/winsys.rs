//! Consultas e pedidos ao Windows: registro, tarefas agendadas, elevação e programas auxiliares sem janela.
use super::js;
use serde_json::Value;
use std::{io::Read, os::windows::process::CommandExt, path::Path, process::{Command, Stdio}, time::{Duration, Instant}};
use windows::{core::{w, HSTRING, PCWSTR}, Win32::{Foundation::ERROR_SUCCESS, Globalization::{MultiByteToWideChar, CP_OEMCP, MULTI_BYTE_TO_WIDE_CHAR_FLAGS}, System::Registry::{RegGetValueW, HKEY_LOCAL_MACHINE, RRF_RT_REG_SZ}, UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_HIDE}}};

/// Texto (REG_SZ) de HKEY_LOCAL_MACHINE, sem espaços nas pontas.
pub fn machine_value(key: &str, name: &str) -> Option<String> {
    let (k, n, mut b, mut size) = (HSTRING::from(key), HSTRING::from(name), vec![0u16; 2048], 4096u32);
    let r = unsafe { RegGetValueW(HKEY_LOCAL_MACHINE, &k, &n, RRF_RT_REG_SZ, None, Some(b.as_mut_ptr().cast()), Some(&mut size)) };
    if r != ERROR_SUCCESS { return None; }
    b.truncate((size as usize / 2).saturating_sub(1));
    Some(String::from_utf16_lossy(&b).trim().to_string())
}

#[derive(Debug, Clone, Default)]
pub struct Done { pub ok: bool, pub code: Option<i32>, pub out: String, pub err: String }
/// Texto dos programas de console: UTF-8 ou a página de código do Windows.
fn console(b: Vec<u8>) -> String {
    match String::from_utf8(b) {
        Ok(s) => s,
        Err(e) => unsafe {
            let b = e.into_bytes();
            let mut o = vec![0u16; b.len()];
            let n = MultiByteToWideChar(CP_OEMCP, MULTI_BYTE_TO_WIDE_CHAR_FLAGS(0), &b, Some(&mut o));
            String::from_utf16_lossy(&o[..n.max(0) as usize])
        },
    }.trim().to_string()
}
/// Roda um programa sem janela e espera; passou do tempo, ele é encerrado.
pub fn run(exe: &str, args: &[&str], timeout: Duration) -> Done {
    const NO_WINDOW: u32 = 0x0800_0000;
    let mut c = match Command::new(exe).args(args).creation_flags(NO_WINDOW).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn() { Ok(c) => c, Err(e) => return Done { err: e.to_string(), ..Done::default() } };
    fn all(r: Option<impl Read + Send + 'static>) -> std::thread::JoinHandle<Vec<u8>> { std::thread::spawn(move || { let mut b = vec![]; if let Some(mut r) = r { let _ = r.read_to_end(&mut b); } b }) }
    let (out, err, start) = (all(c.stdout.take()), all(c.stderr.take()), Instant::now());
    let status = loop {
        match c.try_wait() {
            Ok(Some(s)) => break Some(s),
            Ok(None) if start.elapsed() < timeout => std::thread::sleep(Duration::from_millis(15)),
            _ => { let _ = c.kill(); let _ = c.wait(); break None; }
        }
    };
    let (out, err) = (console(out.join().unwrap_or_default()), console(err.join().unwrap_or_default()));
    let ok = status.is_some_and(|s| s.success());
    Done { ok, code: status.and_then(|s| s.code()), err: if !ok && err.is_empty() { format!("Command failed: {exe} {}", args.join(" ")) } else { err }, out }
}
/// Pelo schtasks.exe: os cmdlets do PowerShell, em alguns Windows, respondem "The parameter is incorrect" e deixam a tarefa
/// num estado que o próprio usuário não consegue iniciar.
pub fn schtasks(args: &[&str]) -> Done { run("schtasks.exe", args, Duration::from_secs(15)) }

/// (comando, argumentos) de uma tarefa agendada, ou None se não existir.
pub fn scheduled_task(name: &str) -> Option<(String, String)> {
    let r = run("schtasks.exe", &["/Query", "/TN", name, "/XML"], Duration::from_secs(5));
    if !r.ok || r.out.is_empty() { return None; }
    let tag = |t: &str| {
        let Some((_, rest)) = r.out.split_once(&format!("<{t}>")) else { return String::new() };
        rest.split_once(&format!("</{t}>")).map_or(String::new(), |x| x.0.replace("&quot;", "\"").replace("&amp;", "&").replace("&lt;", "<").replace("&gt;", ">"))
    };
    Some((tag("Command"), tag("Arguments")))
}
pub fn quote_args(args: &[String]) -> String { args.iter().map(|a| format!("\"{}\"", a.replace('"', "\\\""))).collect::<Vec<_>>().join(" ") }
/// Abre um programa como administrador (o Windows pede a confirmação), sem esperar ele terminar. Err("cancelled") quando
/// a pessoa recusa.
pub fn elevate(exe: &Path, args: &[String]) -> Result<(), String> {
    let (e, a) = (HSTRING::from(exe), HSTRING::from(quote_args(args)));
    match unsafe { ShellExecuteW(None, w!("runas"), &e, &a, PCWSTR::null(), SW_HIDE) }.0 as isize { r if r > 32 => Ok(()), 5 => Err("cancelled".into()), r => Err(format!("ShellExecute {r}")) }
}
/// SID do usuário atual (o nome pode ser ambíguo).
pub fn user_sid() -> Option<String> {
    let r = run("whoami.exe", &["/user", "/fo", "csv", "/nh"], Duration::from_secs(15));
    r.ok.then(|| r.out.rsplit(',').next().unwrap_or("").replace(['"', '\r', '\n'], "")).filter(|s| !s.is_empty())
}
/// Idioma escolhido no app, para quem roda fora dele (auxiliar, instalador).
pub fn saved_language(data_dir: &Path) -> &'static str {
    let v: Value = super::files::read_text(&data_dir.join("config.json")).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default();
    super::i18n::normalize(&v["app"].get("language").map(js::to_str).unwrap_or_default())
}

const RUN: &str = "Software\\Microsoft\\Windows\\CurrentVersion\\Run";
const RUN_APPROVED: &str = "Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run";
/// Programa que abre com o Windows (usuário atual): o comando registrado.
pub fn run_entry(name: &str) -> Option<String> {
    let (k, n, mut b, mut size) = (HSTRING::from(RUN), HSTRING::from(name), vec![0u16; 2048], 4096u32);
    let r = unsafe { RegGetValueW(windows::Win32::System::Registry::HKEY_CURRENT_USER, &k, &n, RRF_RT_REG_SZ, None, Some(b.as_mut_ptr().cast()), Some(&mut size)) };
    (r == ERROR_SUCCESS).then(|| String::from_utf16_lossy(&b[..(size as usize / 2).saturating_sub(1)]))
}
/// Registra (Some) ou tira (None) um programa da inicialização do Windows.
pub fn set_run_entry(name: &str, command: Option<&str>) {
    use windows::Win32::System::Registry::{RegDeleteKeyValueW, RegSetKeyValueW, HKEY_CURRENT_USER, REG_SZ};
    let (k, n) = (HSTRING::from(RUN), HSTRING::from(name));
    unsafe {
        match command {
            Some(c) => {
                let v: Vec<u16> = c.encode_utf16().chain([0]).collect();
                if RegSetKeyValueW(HKEY_CURRENT_USER, &k, &n, REG_SZ.0, Some(v.as_ptr().cast()), (v.len() * 2) as u32) == ERROR_SUCCESS { let _ = RegDeleteKeyValueW(HKEY_CURRENT_USER, &HSTRING::from(RUN_APPROVED), &n); }
            }
            None => { let _ = RegDeleteKeyValueW(HKEY_CURRENT_USER, &k, &n); }
        }
    }
}
