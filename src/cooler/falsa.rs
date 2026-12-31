//! Watercooler simulado, só na compilação de teste: responde 200 a todo comando e grava cada quadro recebido.
use super::{gamdias::frame, Serial, Sys};
use crate::engine::hid::{Api, Device, Endpoint};
use serde_json::Value;
use std::{io::Write, path::PathBuf, time::{SystemTime, UNIX_EPOCH}};
pub struct Falsa;
struct NoHid;
impl Api for NoHid { fn list(&self) -> Result<Vec<Endpoint>, String> { Ok(vec![]) } fn open(&self, _: &str) -> Result<Box<dyn Device>, String> { Err("sem HID".into()) } }
impl Sys for Falsa {
    fn serial_ports(&self) -> Vec<(String, &'static str)> { vec![("COM99".into(), "VID_1B80&PID_B547")] }
    fn hid(&self) -> &dyn Api { &NoHid }
    fn open_serial(&self, _: &str) -> Result<Box<dyn Serial>, u32> { Ok(Box::new(Porta { dir: std::env::var_os("ALADO_TELA").expect("ALADO_TELA").into(), jpeg: vec![], out: vec![], n: 0 })) }
    fn diagnose(&self) -> Value { Value::Null }
}
struct Porta { dir: PathBuf, jpeg: Vec<u8>, out: Vec<u8>, n: u32 }
impl Porta {
    fn note(&self, s: &str) { let t = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_millis(); if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(self.dir.join("log.txt")) { let _ = writeln!(f, "{t} {s}"); } }
}
impl Serial for Porta {
    fn write(&mut self, b: &[u8]) -> Result<(), usize> {
        if self.jpeg.is_empty() && b.first() == Some(&0x5A) {
            let t = String::from_utf8_lossy(b); self.note(&format!("comando {}", t.split("POST ").nth(1).unwrap_or("?").split_whitespace().next().unwrap_or("?")));
            self.out.extend(frame("1 200\r\nAckNumber=1\r\n\r\n")); return Ok(());
        }
        self.jpeg.extend(b);
        if self.jpeg.ends_with(&[0xFF, 0xD9]) {
            let _ = std::fs::write(self.dir.join(format!("{:04}.jpg", self.n)), &self.jpeg); self.note(&format!("quadro {} {}", self.n, self.jpeg.len()));
            self.n += 1; self.jpeg.clear(); self.out.extend(frame("1 200\r\nAckNumber=1\r\n\r\n"));
        }
        Ok(())
    }
    fn read(&mut self, _: u32) -> Vec<u8> { std::mem::take(&mut self.out) }
}
