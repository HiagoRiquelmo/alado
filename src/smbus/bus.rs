//! Barramento SMBus através de um módulo PawnIO oficial (AMD PIIX4/FCH ou Intel I801).
//! ioctl_smbus_xfer: entrada [endereço, 0 escrita | 1 leitura, comando, protocolo, dados × 5]
use super::{ene::Io, pawnio::{Driver, System}, Fail, Res};
use serde_json::json;
use std::{path::Path, rc::Rc};

// mesma numeração do i2c-dev do Linux, que é a do módulo
const BYTE: i64 = 1;
const BYTE_DATA: i64 = 2;
const WORD_DATA: i64 = 3;
const BLOCK_DATA: i64 = 5;
const WRITE: i64 = 0;
const READ: i64 = 1;

pub struct Bus { sys: Rc<dyn System>, dev: Option<Box<dyn Driver>>, pub kind: Option<&'static str> }
impl Bus {
    pub fn new(sys: Rc<dyn System>) -> Self { Self { sys, dev: None, kind: None } }
    pub fn is_open(&self) -> bool { self.dev.is_some() }

    /// Abre o driver e carrega o primeiro módulo compatível com o chipset. `port` (só AMD): 0 = barramento principal, onde
    /// ficam as memórias; 1 = auxiliar (0x0B20), onde várias placas-mãe põem a iluminação. Cada Bus fica numa porta só.
    pub fn open(&mut self, modules: &Path, port: i64) -> Res<&'static str> {
        let mut errors = vec![];
        for (kind, file) in [("PIIX4", "SmbusPIIX4.bin"), ("I801", "SmbusI801.bin")] {
            let p = modules.join(file);
            if !p.exists() { errors.push(format!("{file} missing")); continue; }
            match self.try_open(kind, &p, port) {
                Ok(()) => return Ok(kind),
                Err(e) if matches!(e.code, Some(2 | 3 | 5)) => return Err(e), // sem driver ou sem permissão: o próximo módulo daria no mesmo
                Err(e) => errors.push(format!("{kind}: {}", e.msg)),
            }
        }
        let details = errors.join("; ");
        Err(Fail::new(format!("no compatible SMBus controller: {details}")).text("ram.noSmbus", json!({ "details": details })))
    }
    fn try_open(&mut self, kind: &'static str, module: &Path, port: i64) -> Res<()> {
        let mut dev = self.sys.open()?;
        dev.load(&std::fs::read(module).map_err(|e| Fail::new(e.to_string()))?)?;
        if kind == "PIIX4" { self.locked(|| dev.execute("ioctl_piix4_port_sel", &[port], 1))?; }
        (self.dev, self.kind) = (Some(dev), Some(kind));
        Ok(())
    }
    fn locked<T>(&self, f: impl FnOnce() -> Res<T>) -> Res<T> {
        self.lock()?;
        let r = f();
        self.unlock();
        r
    }
    fn xfer(&self, addr: u8, rw: i64, cmd: u8, proto: i64, data: &[i64]) -> Res<Vec<i64>> {
        let mut input = [i64::from(addr), rw, i64::from(cmd), proto, 0, 0, 0, 0, 0];
        input[4..4 + data.len()].copy_from_slice(data);
        self.dev.as_ref().ok_or_else(|| Fail::new("SMBus fechado"))?.execute("ioctl_smbus_xfer", &input, 5)
    }
    /// None = ninguém respondeu nesse endereço. Barramento ocupado por outro programa é erro: não é "sem memória".
    fn read(&self, addr: u8, cmd: u8, proto: i64) -> Res<Option<u8>> { self.locked(|| Ok(self.xfer(addr, READ, cmd, proto, &[]).ok().and_then(|c| c.first().map(|v| *v as u8)))) }

    /// Leitura em bloco: 1 a 32 bytes, ou None. O tamanho vem no 1º byte; os dados, logo depois dele no módulo da AMD e
    /// a partir da 2ª célula de 64 bits no da Intel.
    pub fn read_block(&self, addr: u8, cmd: u8) -> Res<Option<Vec<u8>>> {
        self.locked(|| {
            let Ok(cells) = self.xfer(addr, READ, cmd, BLOCK_DATA, &[]) else { return Ok(None) };
            let mut raw = [0u8; 40];
            for (i, c) in cells.iter().take(5).enumerate() { raw[i * 8..i * 8 + 8].copy_from_slice(&c.to_le_bytes()); }
            let (len, start) = (raw[0] as usize, if self.kind == Some("I801") { 8 } else { 1 });
            Ok((1..=32).contains(&len).then(|| raw[start..start + len].to_vec()))
        })
    }
}
impl Io for Bus {
    fn lock(&self) -> Res<()> { if self.sys.lock(500) { Ok(()) } else { Err(Fail::new("SMBus busy (another program holds the bus)").text("ram.busBusy", json!({}))) } }
    fn unlock(&self) { self.sys.unlock() }
    fn read_byte(&self, addr: u8) -> Res<Option<u8>> { self.read(addr, 0, BYTE) }
    fn read_byte_data(&self, addr: u8, cmd: u8) -> Res<Option<u8>> { self.read(addr, cmd, BYTE_DATA) }
    fn write_word_data(&self, addr: u8, cmd: u8, word: u16) -> Res<()> { self.locked(|| self.xfer(addr, WRITE, cmd, WORD_DATA, &[word.into()])).map(|_| ()) }
    fn write_byte_data(&self, addr: u8, cmd: u8, v: u8) -> Res<()> { self.locked(|| self.xfer(addr, WRITE, cmd, BYTE_DATA, &[v.into()])).map(|_| ()) }
    /// Escrita em bloco (1 a 32 bytes), empacotada em células de 64 bits: [tamanho, dados…]
    fn write_block_data(&self, addr: u8, cmd: u8, bytes: &[u8]) -> Res<()> {
        if bytes.is_empty() || bytes.len() > 32 { return Err(Fail::new("Bloco SMBus deve ter 1 a 32 bytes")); }
        let mut packed = [0u8; 40];
        packed[0] = bytes.len() as u8;
        packed[1..=bytes.len()].copy_from_slice(bytes);
        let cells: Vec<i64> = packed.chunks_exact(8).map(|c| i64::from_le_bytes(c.try_into().unwrap())).collect();
        self.locked(|| self.xfer(addr, WRITE, cmd, BLOCK_DATA, &cells)).map(|_| ())
    }
}
