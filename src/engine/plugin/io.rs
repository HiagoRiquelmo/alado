//! E/S USB de um aparelho. Fora do Render() tudo sai na hora, como os plugins esperam. Dentro dele as escritas ficam
//! numa fila, que sai de uma vez no fim do quadro, por uma conexão própria (como a thread de escrita do app original).
use crate::engine::hid::{Api, Device};
use std::{rc::Rc, sync::Arc, time::{Duration, Instant}};
use windows::Win32::System::Threading::Sleep;

/// Pausa entre envios. De propósito com o relógio comum do Windows (~16 ms por passo), como no app original: a pausa
/// exata do Rust encurtaria as esperas com que os protocolos dos aparelhos foram testados.
pub fn sleep(ms: f64) {
    if ms.is_nan() || ms <= 0.0 { return; }
    let (t, total) = (Instant::now(), Duration::from_secs_f64(ms.min(5000.0) / 1000.0));
    while let Some(left) = total.checked_sub(t.elapsed()).filter(|d| !d.is_zero()) { unsafe { Sleep((left.as_secs_f64() * 1000.0).ceil() as u32) } }
}

pub enum Op { Write(Vec<u8>), Feature(Vec<u8>), Wait(f64), Reply(Vec<u8>, i32) }
const NO_WRITE: &str = "Cannot write to closed device"; // textos do node-hid
const NO_ACCESS: &str = "Cannot access closed device";
type Handles = Vec<(String, Box<dyn Device>)>;

pub struct Io {
    api: Arc<dyn Api>,
    log: Rc<dyn Fn(&str, String)>,
    open: Handles,          // conexões do plugin (uma por interface usada)
    current: String,
    frame: Handles,         // conexões por onde saem os quadros
    batch: Option<Vec<Op>>, // dentro do Render()
    pub failures: u32,
    lost: bool,
    closed: bool,
}
/// Como terminou o envio de um quadro. `back`: voltou a funcionar depois de falhar (o aparelho perdeu a configuração).
#[derive(Default)]
pub struct Sent { pub back: bool }

impl Io {
    pub fn new(api: Arc<dyn Api>, path: &str, log: Rc<dyn Fn(&str, String)>) -> Result<Self, String> {
        let h = api.open(path)?;
        Ok(Self { api, log, open: vec![(path.into(), h)], current: path.into(), frame: vec![], batch: None, failures: 0, lost: false, closed: false })
    }
    fn fail(&mut self, msg: &str) {
        self.failures += 1;
        if self.failures < 4 || self.failures % 100 == 0 { (self.log)("error", format!("HID: {msg}")); }
    }
    fn guard<T>(&mut self, closed: &str, f: impl FnOnce(&mut dyn Device) -> Result<T, String>) -> Option<T> {
        let cur = &self.current;
        let r = match self.open.iter_mut().find(|h| h.0 == *cur) { Some(h) => f(h.1.as_mut()), None => Err(closed.into()) };
        match r { Ok(v) => { self.failures = 0; Some(v) } Err(e) => { self.fail(&e); None } }
    }
    pub fn set_endpoint(&mut self, path: &str) -> bool {
        if !self.open.iter().any(|h| h.0 == path) {
            match if self.closed { Err(NO_ACCESS.into()) } else { self.api.open(path) } {
                Ok(h) => self.open.push((path.into(), h)),
                Err(e) => { (self.log)("error", format!("set_endpoint: {e}")); return false; }
            }
        }
        self.current = path.into();
        true
    }
    pub fn write(&mut self, b: Vec<u8>) -> f64 {
        if let Some(q) = &mut self.batch { let n = b.len(); q.push(Op::Write(b)); return n as f64; }
        self.guard(NO_WRITE, |d| d.write(&b)).map_or(-1.0, |n| n as f64)
    }
    /// Escreve e espera a resposta (no máximo ms) antes da próxima escrita. Dentro do Render() não devolve nada.
    pub fn write_reply(&mut self, b: Vec<u8>, ms: i32) -> Option<Vec<u8>> {
        if let Some(q) = &mut self.batch { q.push(Op::Reply(b, ms)); return None; }
        self.guard(NO_WRITE, |d| { d.write(&b)?; d.read(ms) })
    }
    pub fn send_feature(&mut self, b: Vec<u8>) -> f64 {
        if let Some(q) = &mut self.batch { let n = b.len(); q.push(Op::Feature(b)); return n as f64; }
        self.guard(NO_ACCESS, |d| d.send_feature(&b)).map_or(-1.0, |n| n as f64)
    }
    /// O plugin vai ler no meio do Render: o que ele já mandou (a pergunta) precisa sair antes.
    fn flush_features(&mut self) {
        if !self.batch.as_ref().is_some_and(|q| q.iter().any(|o| matches!(o, Op::Feature(_)))) { return; }
        for op in self.batch.replace(vec![]).unwrap_or_default() {
            match op {
                Op::Wait(ms) => sleep(ms),
                Op::Feature(b) => { self.guard(NO_ACCESS, |d| d.send_feature(&b)); }
                Op::Write(b) | Op::Reply(b, _) => { self.guard(NO_WRITE, |d| d.write(&b)); }
            }
        }
    }
    pub fn read(&mut self, ms: i32) -> Option<Vec<u8>> { self.flush_features(); self.guard(NO_ACCESS, |d| d.read(ms)) }
    /// len < 0: o plugin não disse o tamanho.
    pub fn get_feature(&mut self, id: u8, len: i64) -> Option<Vec<u8>> {
        self.flush_features();
        if len < 0 { self.fail("need report ID and length parameters in getFeatureReport"); return None; }
        self.guard(NO_ACCESS, |d| d.get_feature(id, len as usize))
    }
    /// Dentro do Render() a espera entra na fila, entre um relatório e outro.
    pub fn pause(&mut self, ms: f64) {
        match &mut self.batch { Some(q) if q.iter().any(|o| matches!(o, Op::Feature(_))) => q.push(Op::Wait(ms)), _ => sleep(ms) }
    }
    pub fn begin_frame(&mut self) { self.batch = Some(vec![]); }
    /// Manda o quadro ao aparelho. None se o plugin não escreveu nada.
    pub fn end_frame(&mut self) -> Option<Sent> {
        let ops = self.batch.take().filter(|q| !q.is_empty())?;
        let path = self.current.clone();
        let r = self.frame_handle(&path).and_then(|i| write_frame(self.frame[i].1.as_mut(), &ops));
        match r {
            Err(e) => { self.frame.retain(|h| h.0 != path); self.lost = true; self.fail(&e); Some(Sent::default()) } // reabre no próximo
            Ok(()) => { self.failures = 0; Some(Sent { back: std::mem::take(&mut self.lost) }) }
        }
    }
    fn frame_handle(&mut self, path: &str) -> Result<usize, String> {
        if let Some(i) = self.frame.iter().position(|h| h.0 == path) { return Ok(i); }
        self.frame.push((path.into(), self.api.open(path)?));
        Ok(self.frame.len() - 1)
    }
    pub fn close(&mut self) { self.frame.clear(); self.open.clear(); self.closed = true; }
}

fn write_frame(d: &mut dyn Device, ops: &[Op]) -> Result<(), String> {
    // respostas velhas (de quadros anteriores ou de outra conexão) fariam a espera terminar antes da hora
    if ops.iter().any(|o| matches!(o, Op::Reply(_, ms) if *ms != 0)) { for _ in 0..64 { if d.read(0)?.is_empty() { break; } } }
    let mut wait = true; // faltou uma resposta: não espera pelas outras deste quadro
    for op in ops {
        match op {
            Op::Wait(ms) => sleep(*ms),
            Op::Write(b) => { d.write(b)?; }
            Op::Feature(b) => { d.send_feature(b)?; }
            Op::Reply(b, ms) => { d.write(b)?; if wait { wait = !d.read(*ms)?.is_empty(); } }
        }
    }
    Ok(())
}
