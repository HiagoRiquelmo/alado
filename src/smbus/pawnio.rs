//! Acesso ao driver PawnIO (assinado) diretamente por DeviceIoControl.
//!   LOAD_BINARY = (41394 << 16) | (0x821 << 2)   entrada: módulo assinado
//!   EXECUTE     = (41394 << 16) | (0x841 << 2)   entrada: nome da função (32 bytes) + valores int64; saída: int64[]
use super::{Fail, Res};
use serde_json::json;
use windows::{core::w, Win32::{Foundation::{CloseHandle, GetLastError, HANDLE, WAIT_ABANDONED, WAIT_OBJECT_0}, Storage::FileSystem::{CreateFileW, FILE_FLAGS_AND_ATTRIBUTES, FILE_SHARE_NONE, OPEN_EXISTING}, System::{Threading::{CreateMutexW, ReleaseMutex, WaitForSingleObject}, IO::DeviceIoControl}}};

const LOAD: u32 = (41394 << 16) | (0x821 << 2);
const EXECUTE: u32 = (41394 << 16) | (0x841 << 2);
const NAME_LEN: usize = 32;

/// O driver aberto. Os testes usam um simulado.
pub trait Driver {
    fn load(&mut self, blob: &[u8]) -> Res<()>;
    fn execute(&self, name: &str, input: &[i64], out: usize) -> Res<Vec<i64>>;
}
/// Quem abre o driver e guarda a trava do barramento, que é do PC inteiro.
pub trait System {
    fn open(&self) -> Res<Box<dyn Driver>>;
    fn lock(&self, ms: u32) -> bool;
    fn unlock(&self);
}

struct PawnIo(HANDLE);
impl Drop for PawnIo { fn drop(&mut self) { unsafe { let _ = CloseHandle(self.0); } } }
impl Driver for PawnIo {
    fn load(&mut self, blob: &[u8]) -> Res<()> {
        let mut n = 0;
        unsafe {
            if DeviceIoControl(self.0, LOAD, Some(blob.as_ptr().cast()), blob.len() as u32, None, 0, Some(&mut n), None).is_err() {
                let code = GetLastError().0;
                return Err(Fail::new(format!("module refused by the driver (Win32 error {code})")).text("ram.moduleRefused", json!({ "code": code })));
            }
        }
        Ok(())
    }
    fn execute(&self, name: &str, input: &[i64], out: usize) -> Res<Vec<i64>> {
        let mut b = vec![0u8; NAME_LEN];
        b[..name.len()].copy_from_slice(name.as_bytes());
        for v in input { b.extend(v.to_le_bytes()); }
        let (mut o, mut n) = (vec![0i64; out.max(1)], 0u32);
        unsafe {
            if DeviceIoControl(self.0, EXECUTE, Some(b.as_ptr().cast()), b.len() as u32, Some(o.as_mut_ptr().cast()), (out * 8) as u32, Some(&mut n), None).is_err() {
                return Err(Fail::new(format!("{name} falhou (erro {})", GetLastError().0)));
            }
        }
        o.truncate(n as usize / 8);
        Ok(o)
    }
}

/// O PC de verdade: driver PawnIO e a trava global que firmware e outros programas usam para dividir o SMBus.
pub struct Real(Option<HANDLE>);
impl Real { pub fn new() -> Self { Self(unsafe { CreateMutexW(None, false, w!("Global\\Access_SMBUS.HTP.Method")) }.ok()) } }
impl Default for Real { fn default() -> Self { Self::new() } }
impl Drop for Real { fn drop(&mut self) { if let Some(h) = self.0 { unsafe { let _ = CloseHandle(h); } } } }
impl System for Real {
    fn open(&self) -> Res<Box<dyn Driver>> {
        const READ_WRITE: u32 = 0x8000_0000 | 0x4000_0000;
        match unsafe { CreateFileW(w!("\\\\?\\GLOBALROOT\\Device\\PawnIO"), READ_WRITE, FILE_SHARE_NONE, None, OPEN_EXISTING, FILE_FLAGS_AND_ATTRIBUTES(0), None) } {
            Ok(h) => Ok(Box::new(PawnIo(h))),
            Err(_) => {
                let code = unsafe { GetLastError().0 };
                let key = match code { 2 | 3 => "ram.driverMissing", 5 => "ram.driverDenied", _ => "ram.driverOpen" };
                Err(Fail { code: Some(code), ..Fail::new(format!("PawnIO open failed (Win32 error {code})")).text(key, json!({ "code": code })) })
            }
        }
    }
    fn lock(&self, ms: u32) -> bool { self.0.is_none_or(|h| { let r = unsafe { WaitForSingleObject(h, ms) }; r == WAIT_OBJECT_0 || r == WAIT_ABANDONED }) }
    fn unlock(&self) { if let Some(h) = self.0 { unsafe { let _ = ReleaseMutex(h); } } }
}
