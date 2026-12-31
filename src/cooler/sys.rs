//! Porta COM, registro e estado do USB pelo Windows.
use super::{gamdias::MODELS, Serial};
use crate::{base::winsys, engine::hid::{Api, Hidapi}};
use serde_json::{json, Value};
use std::time::Duration;
use windows::{core::{w, HSTRING, PWSTR}, Win32::{Devices::Communication::*, Foundation::*, Storage::FileSystem::*, System::Registry::*}};

/// 115200 8N1. A porta não é "overlapped": o Windows faz uma operação por vez, e nunca há leitura pendente numa escrita.
struct Com { h: HANDLE, wait: u32 }
unsafe impl Send for Com {}
impl Com {
    fn timeouts(&mut self, ms: u32) {
        if self.wait == ms { return; }
        self.wait = ms;
        let t = COMMTIMEOUTS { ReadIntervalTimeout: u32::MAX, ReadTotalTimeoutMultiplier: if ms > 0 { u32::MAX } else { 0 }, ReadTotalTimeoutConstant: ms, WriteTotalTimeoutMultiplier: 0, WriteTotalTimeoutConstant: 1000 };
        unsafe { let _ = SetCommTimeouts(self.h, &t); }
    }
}
impl Drop for Com { fn drop(&mut self) { unsafe { let _ = CloseHandle(self.h); } } }
impl Serial for Com {
    fn write(&mut self, b: &[u8]) -> Result<(), usize> {
        let mut n = 0;
        let ok = unsafe { WriteFile(self.h, Some(b), Some(&mut n), None) }.is_ok();
        if ok && n as usize == b.len() { Ok(()) } else { Err(n as usize) }
    }
    fn read(&mut self, ms: u32) -> Vec<u8> {
        self.timeouts(ms);
        let (mut b, mut n) = (vec![0u8; 4096], 0);
        if unsafe { ReadFile(self.h, Some(&mut b), Some(&mut n), None) }.is_err() { n = 0; }
        b.truncate(n as usize);
        b
    }
}

struct Key(HKEY);
impl Drop for Key { fn drop(&mut self) { unsafe { let _ = RegCloseKey(self.0); } } }
impl Key {
    fn open(at: HKEY, path: &str) -> Option<Key> { let mut k = HKEY::default(); unsafe { RegOpenKeyExW(at, &HSTRING::from(path), None, KEY_READ, &mut k) }.is_ok().then_some(Key(k)) }
    fn children(&self) -> Vec<String> {
        (0..).map_while(|i| { let (mut b, mut n) = ([0u16; 256], 256u32); unsafe { RegEnumKeyExW(self.0, i, Some(PWSTR(b.as_mut_ptr())), &mut n, None, None, None, None) }.is_ok().then(|| String::from_utf16_lossy(&b[..n as usize])) }).collect()
    }
    /// Textos (REG_SZ) da chave: (nome, valor).
    fn texts(&self) -> Vec<(String, String)> {
        (0..).map_while(|i| {
            let (mut b, mut n, mut kind, mut d, mut size) = ([0u16; 1024], 1024u32, 0u32, [0u16; 2048], 4096u32);
            let r = unsafe { RegEnumValueW(self.0, i, Some(PWSTR(b.as_mut_ptr())), &mut n, None, Some(&mut kind), Some(d.as_mut_ptr().cast()), Some(&mut size)) };
            if r == ERROR_MORE_DATA { return Some(None); }
            r.is_ok().then(|| (kind == REG_SZ.0).then(|| (String::from_utf16_lossy(&b[..n as usize]), String::from_utf16_lossy(&d[..size as usize / 2]).trim_end_matches('\0').to_string())))
        }).flatten().collect()
    }
    fn port_names(&self, out: &mut Vec<String>) {
        out.extend(self.texts().into_iter().filter(|v| v.0.eq_ignore_ascii_case("PortName")).map(|v| v.1.to_uppercase()));
        for c in self.children() { if let Some(k) = Key::open(self.0, &c) { k.port_names(out); } }
    }
}

pub struct Real;
impl super::Sys for Real {
    /// De qualquer interface (MI_xx) dos modelos conhecidos. Só leitura do registro, sem abrir porta nenhuma.
    fn serial_ports(&self) -> Vec<(String, &'static str)> {
        let com = |s: &str| s.strip_prefix("COM").is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()));
        let active: Vec<String> = Key::open(HKEY_LOCAL_MACHINE, "HARDWARE\\DEVICEMAP\\SERIALCOMM").map(|k| k.texts().into_iter().map(|v| v.1.to_uppercase()).filter(|v| com(v)).collect()).unwrap_or_default();
        if active.is_empty() { return vec![]; }
        let Some(usb) = Key::open(HKEY_LOCAL_MACHINE, "SYSTEM\\CurrentControlSet\\Enum\\USB") else { return vec![] };
        let mut out: Vec<(String, &'static str)> = vec![];
        for name in usb.children() {
            let Some(m) = MODELS.iter().find(|m| name.to_uppercase().starts_with(m.id)) else { continue };
            let mut ports = vec![];
            if let Some(k) = Key::open(usb.0, &name) { k.port_names(&mut ports); }
            for p in ports { if active.contains(&p) && !out.iter().any(|o| o.0 == p) { out.push((p, m.id)); } }
        }
        out
    }
    fn hid(&self) -> &dyn Api { &Hidapi }
    fn open_serial(&self, name: &str) -> Result<Box<dyn Serial>, u32> {
        unsafe {
            // compartilhamento 0: porta COM é sempre exclusiva; se outro programa a abriu, dá erro 5
            let h = CreateFileW(&HSTRING::from(format!("\\\\.\\{name}")), (GENERIC_READ | GENERIC_WRITE).0, FILE_SHARE_NONE, None, OPEN_EXISTING, FILE_FLAGS_AND_ATTRIBUTES(0), None).map_err(|e| e.code().0 as u32 & 0xFFFF)?;
            let mut d = DCB { DCBlength: size_of::<DCB>() as u32, ..Default::default() };
            let _ = GetCommState(h, &mut d);
            let _ = BuildCommDCBW(w!("baud=115200 parity=N data=8 stop=1"), &mut d);
            let _ = SetCommState(h, &d);
            let mut c = Com { h, wait: u32::MAX };
            c.timeouts(0);
            Ok(Box::new(c))
        }
    }
    /// Aparelho com problema (ou o "desconhecido" de quando o descritor USB falha): usb-error; aparece, mas sem porta de um
    /// modelo conhecido: incompatible; nada: missing.
    fn diagnose(&self) -> Value {
        let ids: Vec<String> = ["USB\\VID_0000&PID_0001*".into(), "USB\\VID_1B80*".into()].into_iter().chain(MODELS.iter().map(|m| format!("USB\\{}*", m.id))).map(|i| format!("$_.InstanceId -like '{i}'")).collect();
        let cmd = format!("Get-PnpDevice -PresentOnly | Where-Object {{ {} }} | ForEach-Object {{ \"$($_.Status)|$($_.FriendlyName)|$($_.InstanceId)\" }}", ids.join(" -or "));
        diagnosis(&winsys::run("powershell.exe", &["-NoProfile", "-NonInteractive", "-Command", &cmd], Duration::from_secs(60)).out)
    }
}
pub fn diagnosis(out: &str) -> Value {
    let list: Vec<Vec<&str>> = out.lines().filter(|l| !l.is_empty()).map(|l| l.split('|').collect()).collect();
    let get = |d: &[&str], i: usize| d.get(i).copied().unwrap_or("").to_string();
    let say = |s: &str, d: &[&str]| json!({ "state": s, "device": { "name": get(d, 1), "port": get(d, 2) } });
    if let Some(d) = list.iter().find(|d| d[0] != "OK") { return say("usb-error", d); }
    // 1D6B é um VID genérico: sozinho não diz que é a Gamdias
    if let Some(d) = list.iter().find(|d| get(d, 2).to_uppercase().contains("VID_1B80")) { return say("incompatible", d); }
    json!({ "state": "missing" })
}
