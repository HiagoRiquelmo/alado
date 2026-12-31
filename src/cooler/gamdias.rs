//! Protocolo das telas Gamdias (AURA GL360 LCD, CHIONE LCD), por porta serial ou HID conforme a revisão do aparelho.
use super::{tr, Fault, Res, Serial, Sys, Text};
use crate::{base::js, engine::hid::Device};
use serde_json::{json, Value};
use std::time::{Duration, Instant};

const HEAD: u8 = 0x5A;
const ESC: u8 = 0x5B;

pub struct Model { pub id: &'static str, pub vid: u16, pub pid: u16, pub name: &'static str, pub width: u32, pub height: u32, pub untested: bool }
const fn model(id: &'static str, vid: u16, pid: u16, name: &'static str, width: u32, height: u32, untested: bool) -> Model { Model { id, vid, pid, name, width, height, untested } }
pub static MODELS: [Model; 4] = [
    model("VID_1B80&PID_B547", 0x1B80, 0xB547, "Gamdias AURA GL360 LCD", 480, 480, false),
    model("VID_1B80&PID_B53D", 0x1B80, 0xB53D, "Gamdias CHIONE LCD", 480, 480, false),
    model("VID_1B80&PID_B53B", 0x1B80, 0xB53B, "Gamdias BOREAS LCD", 272, 480, true),
    model("VID_1D6B&PID_0111", 0x1D6B, 0x0111, "Gamdias LCD", 480, 480, false),
];
#[derive(Clone)]
pub struct Info { pub serial: bool, pub path: String, pub model: &'static Model }
impl Info { pub fn kind(&self) -> &'static str { if self.serial { "serial" } else { "hid" } } }

pub fn detect(sys: &dyn Sys) -> Vec<Info> {
    let mut out: Vec<Info> = sys.serial_ports().into_iter().filter_map(|(com, id)| Some(Info { serial: true, path: com, model: MODELS.iter().find(|m| m.id == id)? })).collect();
    for d in sys.hid().list().unwrap_or_default() {
        if let Some(m) = MODELS.iter().find(|m| m.vid == d.vendor_id && m.pid == d.product_id) { if !out.iter().any(|i| i.path == d.path) { out.push(Info { serial: false, path: d.path, model: m }); } }
    }
    out
}

/// Moldura de um comando: 0x5A | tamanho(2) | texto | soma | 0x5A, com 0x5A/0x5B escapados no meio.
pub fn frame(text: &str) -> Vec<u8> {
    let n = text.len() + 5;
    let mut raw = vec![(n >> 8) as u8, n as u8];
    raw.extend(text.as_bytes());
    raw.push(raw.iter().fold(0u8, |s, b| s.wrapping_add(*b)));
    let mut out = vec![HEAD];
    for b in raw { match b { HEAD => out.extend([ESC, 1]), ESC => out.extend([ESC, 2]), b => out.push(b) } }
    out.push(HEAD);
    out
}
/// Resposta da tela: status e JSON, ou o nome do defeito (short, checksum, nostatus).
pub type Answer = Result<(u32, Option<Value>), &'static str>;
/// Primeira resposta completa de `buf` e quantos bytes ela ocupou; None se ainda falta chegar algo.
/// Texto: "<seq> <status>\r\nAckNumber=1\r\n[ContentType=json\r\nContentLength=n\r\n]\r\n[json]".
pub fn parse_reply(buf: &[u8]) -> Option<(Answer, usize)> {
    let start = buf.iter().position(|b| *b == HEAD)?;
    let end = start + 1 + buf[start + 1..].iter().position(|b| *b == HEAD)?;
    let (mut raw, mut it) = (vec![], buf[start + 1..end].iter());
    while let Some(b) = it.next() { raw.push(if *b == ESC { if it.next() == Some(&1) { HEAD } else { ESC } } else { *b }); }
    Some((read(&raw), end + 1))
}
fn read(raw: &[u8]) -> Answer {
    if raw.len() < 4 { return Err("short"); }
    let (body, sum) = raw.split_at(raw.len() - 1);
    if body.iter().fold(0u8, |s, b| s.wrapping_add(*b)) != sum[0] || usize::from(raw[0]) << 8 | usize::from(raw[1]) != raw.len() + 2 { return Err("checksum"); }
    let text: String = body[2..].iter().map(|b| *b as char).collect();
    let line = text.split_once("\r\n").ok_or("nostatus")?.0;
    let (seq, status) = line.split_once(' ').ok_or("nostatus")?;
    let digits = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit());
    if !digits(seq) || !digits(status) || status.len() != 3 { return Err("nostatus"); }
    Ok((status.parse().unwrap_or(0), text.split("\r\n\r\n").nth(1).and_then(|b| serde_json::from_str(b).ok())))
}
/// Texto de um comando (protocolo antigo, o padrão do ZEUS CAST).
pub fn command(name: &str, body: Option<&Value>) -> String {
    let Some(b) = body.map(Value::to_string) else { return format!("POST {name}\r\n\r\n") };
    format!("POST {name} 1\r\nContentType=json\r\nContentLength={}\r\n\r\n{b}", b.len())
}
/// Pedaços de um quadro ao vivo em HID: cabeçalho de 24 bytes + até 1000 bytes do JPEG.
pub fn hid_chunks(jpeg: &[u8]) -> Vec<Vec<u8>> {
    let count = jpeg.len() / 1000 + 1;
    jpeg.chunks(1000).enumerate().map(|(i, p)| {
        let n = p.len() + 21;
        let mut c = vec![0x5C, (n >> 8) as u8, n as u8, 1, (count >> 8) as u8, count as u8, (i >> 8) as u8, i as u8, 1];
        c.resize(24, 0);
        c.extend(p);
        c
    }).collect()
}
/// Relatórios HID de 1025 bytes (report ID 0 + até 1024 bytes, completados com zero).
pub fn hid_reports(data: &[u8]) -> Vec<Vec<u8>> { data.chunks(1024).map(|p| { let mut r = vec![0u8]; r.extend(p); r.resize(1025, 0); r }).collect() }

/// Pelo HID a tela só recebe: não há leitura de confirmação, como no ZEUS CAST.
enum Port { Serial(Box<dyn Serial>, Vec<u8>), Hid(Box<dyn Device>) }
/// Uma tela conectada. Fecha a porta ao ser descartada.
pub struct Conn { pub info: Info, pub device: Value, port: Port, text: Text }
impl Conn {
    pub fn open(sys: &dyn Sys, info: Info, text: Text) -> Res<Conn> {
        let at = json!({ "port": info.path });
        let port = if info.serial {
            Port::Serial(sys.open_serial(&info.path).map_err(|e| match e {
                5 => Fault { code: "busy", message: tr(&text, "lcd.portBusy", at) },
                2 => Fault { code: "gone", message: tr(&text, "lcd.portGone", at) },
                e => Fault { code: "open", message: tr(&text, "lcd.portOpen", json!({ "port": info.path, "code": e })) },
            })?, vec![])
        } else { Port::Hid(sys.hid().open(&info.path).map_err(|e| Fault { code: "busy", message: tr(&text, "lcd.hidBusy", json!({ "error": e })) })?) };
        let mut c = Conn { info, device: Value::Null, port, text };
        c.drain();
        // mesma sequência do ZEUS CAST ao conectar, mais o modo de imagens ao vivo
        c.request("power", Some(json!({ "event": "resume" })), 1500)?;
        let hello = c.request("conn", None, 1500)?.unwrap_or_default();
        c.request("timeout", Some(json!({ "value": 0 })), 1500)?;
        c.request("realtimeDisplay", Some(json!({ "enable": true })), 1500)?;
        let v = |k: &str| hello.get("version").and_then(|v| v.get(k)).filter(|v| js::truthy(Some(v))).cloned();
        let m = c.info.model;
        c.device = json!({ "name": m.name, "model": m.id, "port": c.info.path, "kind": c.info.kind(), "width": m.width, "height": m.height, "untested": m.untested, "firmware": v("firmware"), "hardware": v("hardware"), "app": v("app") });
        Ok(c)
    }
    fn write(&mut self, b: &[u8]) -> Res<()> {
        match &mut self.port {
            Port::Serial(p, _) => p.write(b).map_err(|n| Fault { code: "send", message: tr(&self.text, "lcd.shortWrite", json!({ "done": n, "total": b.len() })) }),
            Port::Hid(d) => hid_reports(b).iter().try_for_each(|r| d.write(r).map(|_| ()).map_err(|message| Fault { code: "send", message })),
        }
    }
    /// Descarta o que a tela mandou sem ninguém pedir, sem esperar; devolve o que acabou de chegar.
    fn drain(&mut self) -> Vec<u8> { match &mut self.port { Port::Serial(p, pending) => { pending.clear(); p.read(0) } Port::Hid(_) => vec![] } }
    /// Manda um comando e confere a resposta 200. Devolve o JSON dela.
    fn request(&mut self, name: &str, body: Option<Value>, ms: u64) -> Res<Option<Value>> {
        self.write(&frame(&command(name, body.as_ref())))?;
        let Port::Serial(p, pending) = &mut self.port else { return Ok(None) };
        let end = Instant::now() + Duration::from_millis(ms);
        let answer = loop {
            if let Some((a, n)) = parse_reply(pending) { pending.drain(..n); break Some(a); }
            let left = end.saturating_duration_since(Instant::now());
            if left.is_zero() { break None; }
            pending.extend(p.read((left.as_millis() as u32).clamp(1, 100)));
        };
        let t = &self.text;
        match answer {
            Some(Ok((200, j))) => Ok(j),
            Some(Ok((s, _))) => Err(Fault { code: "protocol", message: tr(t, "lcd.refused", json!({ "command": name, "code": s })) }),
            Some(Err(e)) => Err(Fault { code: "protocol", message: tr(t, "lcd.badReply", json!({ "command": name, "error": tr(t, &format!("lcd.reply.{e}"), Value::Null) })) }),
            None => Err(Fault { code: "no-response", message: tr(t, "lcd.noAnswer", json!({ "command": name, "port": self.info.path })) }),
        }
    }
    pub fn brightness(&mut self, v: f64) -> Res<()> { self.request("brightness", Some(json!({ "value": js::num(js::round(v).clamp(0.0, 100.0)) })), 1500).map(|_| ()) }
    pub fn frame(&mut self, jpeg: &[u8]) -> Res<()> {
        if let Port::Hid(_) = self.port { return hid_chunks(jpeg).iter().try_for_each(|c| self.write(c)); }
        jpeg.chunks(1024).try_for_each(|c| self.write(c))?;
        // o que a tela devolveu desde o último quadro (nada pode acumular na porta): 200 confirma o recebimento
        let (buf, mut at) = (self.drain(), 0);
        while let Some((a, n)) = parse_reply(&buf[at..]) {
            at += n;
            let reason: Value = match a { Ok((200, _)) => continue, Ok((s, _)) => s.into(), Err(e) => tr(&self.text, &format!("lcd.reply.{e}"), Value::Null).into() };
            return Err(Fault { code: "protocol", message: tr(&self.text, "lcd.imageRefused", json!({ "reason": reason })) });
        }
        Ok(())
    }
    pub fn close(&mut self) { let _ = self.request("realtimeDisplay", Some(json!({ "enable": false })), 500); }
}
