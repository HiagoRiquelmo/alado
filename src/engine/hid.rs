//! USB (HID). Chama a hidapi do mesmo jeito que o node-hid: tamanhos, esperas e mensagens de erro iguais.
use serde_json::{Map, Value};
use std::{ffi::{c_char, c_int, c_void, CStr, CString}, ptr::null_mut, sync::{Mutex, Once}};

#[repr(C)]
struct Info { path: *const c_char, vendor_id: u16, product_id: u16, serial: *const u16, release: u16, manufacturer: *const u16, product: *const u16, usage_page: u16, usage: u16, interface: c_int, next: *mut Info, bus: c_int }
extern "C" {
    fn hid_init() -> c_int;
    fn hid_enumerate(vid: u16, pid: u16) -> *mut Info;
    fn hid_free_enumeration(d: *mut Info);
    fn hid_open_path(p: *const c_char) -> *mut c_void;
    fn hid_close(d: *mut c_void);
    fn hid_write(d: *mut c_void, b: *const u8, n: usize) -> c_int;
    fn hid_read_timeout(d: *mut c_void, b: *mut u8, n: usize, ms: c_int) -> c_int;
    fn hid_send_feature_report(d: *mut c_void, b: *const u8, n: usize) -> c_int;
    fn hid_get_feature_report(d: *mut c_void, b: *mut u8, n: usize) -> c_int;
    fn hid_error(d: *mut c_void) -> *const u16;
    fn hid_read_error(d: *mut c_void) -> *const u16;
}

/// Uma interface HID, no formato que os plugins recebem.
#[derive(Clone, Default, PartialEq, Debug)]
pub struct Endpoint { pub path: String, pub vendor_id: u16, pub product_id: u16, pub interface: i32, pub usage: u16, pub usage_page: u16, pub serial: String, pub product: String, pub manufacturer: String }
impl Endpoint {
    pub fn json(&self) -> Value {
        let mut m = Map::new();
        let mut put = |k: &str, v: Value| { m.insert(k.into(), v); };
        put("path", self.path.as_str().into()); put("vendor_id", self.vendor_id.into()); put("product_id", self.product_id.into()); put("interface", self.interface.into());
        // zero = não informado: o node-hid nem cria o campo
        if self.usage != 0 { put("usage", self.usage.into()); }
        if self.usage_page != 0 { put("usage_page", self.usage_page.into()); }
        put("collection", 0.into()); put("serial_number", self.serial.as_str().into()); put("product", self.product.as_str().into()); put("manufacturer", self.manufacturer.as_str().into());
        Value::Object(m)
    }
}

/// Acesso ao USB. Os testes trocam por um que simula os aparelhos.
pub trait Api: Send + Sync {
    fn list(&self) -> Result<Vec<Endpoint>, String>;
    fn open(&self, path: &str) -> Result<Box<dyn Device>, String>;
}
/// Uma conexão aberta; fecha ao ser descartada.
pub trait Device: Send {
    fn write(&mut self, b: &[u8]) -> Result<usize, String>;
    /// Vazio se nada chegou em `ms`.
    fn read(&mut self, ms: i32) -> Result<Vec<u8>, String>;
    fn send_feature(&mut self, b: &[u8]) -> Result<usize, String>;
    fn get_feature(&mut self, id: u8, len: usize) -> Result<Vec<u8>, String>;
}

/// A lista e a abertura usam erros globais da hidapi: uma por vez, como no node-hid.
static LOCK: Mutex<()> = Mutex::new(());
static INIT: Once = Once::new();

unsafe fn wide(p: *const u16) -> String {
    if p.is_null() { return String::new(); }
    let mut n = 0;
    while *p.add(n) != 0 { n += 1; }
    String::from_utf16_lossy(std::slice::from_raw_parts(p, n))
}
unsafe fn with_error(msg: String, err: *const u16) -> String {
    let e = wide(err);
    if e.is_empty() || e == "Success" { return msg; }
    format!("{msg}: {}", e.encode_utf16().map(|c| if (0x20..0x7f).contains(&c) { c as u8 as char } else { '?' }).collect::<String>())
}

pub struct Hidapi;
impl Api for Hidapi {
    fn list(&self) -> Result<Vec<Endpoint>, String> {
        let _g = LOCK.lock().unwrap_or_else(|e| e.into_inner());
        INIT.call_once(|| unsafe { hid_init(); });
        let mut out = Vec::new();
        unsafe {
            let first = hid_enumerate(0, 0);
            let mut p = first;
            while let Some(d) = p.as_ref() {
                out.push(Endpoint {
                    path: if d.path.is_null() { String::new() } else { CStr::from_ptr(d.path).to_string_lossy().into_owned() },
                    vendor_id: d.vendor_id, product_id: d.product_id, interface: d.interface, usage: d.usage, usage_page: d.usage_page,
                    serial: wide(d.serial), product: wide(d.product), manufacturer: wide(d.manufacturer),
                });
                p = d.next;
            }
            hid_free_enumeration(first);
        }
        Ok(out)
    }
    fn open(&self, path: &str) -> Result<Box<dyn Device>, String> {
        let _g = LOCK.lock().unwrap_or_else(|e| e.into_inner());
        INIT.call_once(|| unsafe { hid_init(); });
        let c = CString::new(path).map_err(|e| e.to_string())?;
        unsafe {
            let h = hid_open_path(c.as_ptr());
            if h.is_null() { return Err(with_error(format!("cannot open device with path {path}"), hid_error(null_mut()))); }
            Ok(Box::new(Handle(h)))
        }
    }
}

struct Handle(*mut c_void);
unsafe impl Send for Handle {} // usada por uma thread de cada vez (a do aparelho)
impl Drop for Handle { fn drop(&mut self) { unsafe { hid_close(self.0) } } }
impl Device for Handle {
    fn write(&mut self, b: &[u8]) -> Result<usize, String> {
        unsafe { let n = hid_write(self.0, b.as_ptr(), b.len()); if n < 0 { Err(with_error("Cannot write to hid device".into(), hid_error(self.0))) } else { Ok(n as usize) } }
    }
    fn read(&mut self, ms: i32) -> Result<Vec<u8>, String> {
        let mut b = [0u8; 2048];
        unsafe { let n = hid_read_timeout(self.0, b.as_mut_ptr(), b.len(), ms); if n < 0 { Err(with_error("could not read data from device".into(), hid_read_error(self.0))) } else { Ok(b[..n as usize].to_vec()) } }
    }
    fn send_feature(&mut self, b: &[u8]) -> Result<usize, String> {
        unsafe { let n = hid_send_feature_report(self.0, b.as_ptr(), b.len()); if n < 0 { Err(with_error("could not send feature report to device".into(), hid_error(self.0))) } else { Ok(n as usize) } }
    }
    fn get_feature(&mut self, id: u8, len: usize) -> Result<Vec<u8>, String> {
        if len == 0 { return Err("Length parameter must be greater than zero in getFeatureReport".into()); }
        let mut b = vec![0u8; len];
        b[0] = id;
        unsafe { let n = hid_get_feature_report(self.0, b.as_mut_ptr(), len); if n < 0 { Err(with_error("could not get feature report from device".into(), hid_error(self.0))) } else { b.truncate(n as usize); Ok(b) } }
    }
}
