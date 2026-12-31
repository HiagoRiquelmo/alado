//! Barramento I2C das placas AMD pela biblioteca oficial do driver (ADL, atiadlxx.dll). É por ele que os fabricantes ligam o
//! chip de LEDs. O driver da AMD fala com o hardware; aqui só se monta o pedido (ADLI2C).
//! Estruturas: ADL SDK oficial (adl_structures.h / adl_defines.h).
use super::load_library;
use crate::smbus::{ene::Io, Res};
use std::{collections::HashSet, ffi::c_void, mem::transmute, path::PathBuf, ptr::null_mut, sync::{Arc, Mutex, MutexGuard}, time::{Duration, Instant}};
use windows::{core::s, Win32::{Foundation::HMODULE, System::LibraryLoader::GetProcAddress}};

const READ: i32 = 1;
const WRITE: i32 = 2;
const LINE_OEM: i32 = 1; // linha I2C onde os fabricantes põem o chip de LEDs
const SPEED_KHZ: i32 = 100;
const INFO: usize = 1572; // AdapterInfo (Windows): 2 int + 256 + 4 int + 2×256 + 2 int + 3×256 + int
const INFO_INDEX: usize = 4;
const INFO_BUS: usize = 264;
const INFO_PNP: usize = 1312;
const ASIC_INTEGRATED: i32 = 1 << 1; // vídeo do processador, não é placa
const RETRY: Duration = Duration::from_secs(10);

#[repr(C)]
struct I2c { size: i32, line: i32, address: i32, offset: i32, action: i32, speed: i32, data_size: i32, data: *mut u8 }
type Ctx = *mut c_void;
struct Api {
    ctx: Ctx,
    count: unsafe extern "system" fn(Ctx, *mut i32) -> i32,
    info: unsafe extern "system" fn(Ctx, *mut c_void, i32) -> i32,
    i2c: unsafe extern "system" fn(Ctx, i32, *mut I2c) -> i32,
    asic: Option<unsafe extern "system" fn(Ctx, i32, *mut i32, *mut i32) -> i32>, // drivers antigos podem não ter
}
unsafe extern "C" { fn malloc(size: usize) -> *mut c_void; }
/// A ADL pede memória por aqui.
unsafe extern "system" fn alloc(size: i32) -> *mut c_void { unsafe { malloc(size.max(0) as usize) } }

/// Placa AMD, com os números lidos do PNP do Windows (PCI\VEN_1002&DEV_73BF&SUBSYS_E4391DA2).
pub struct Adapter { pub index: i32, pub integrated: bool, pub dev: u16, pub sub_vendor: u16, pub sub_device: u16 }

/// O driver ainda subindo (Alado iniciando com o Windows) não é falha para sempre: tenta de novo depois de 10 s.
pub struct Adl { path: PathBuf, lib: Option<HMODULE>, api: Option<Api>, failed: Option<Instant>, waiting: bool }
unsafe impl Send for Adl {} // o contexto da ADL2 não é preso a uma thread; o Mutex serializa as chamadas
impl Adl {
    pub fn new(path: PathBuf) -> Self { Self { path, lib: None, api: None, failed: None, waiting: false } }
    /// Driver instalado, mas a ADL não abriu: vale tentar de novo.
    pub fn waiting(&self) -> bool { self.waiting }
    /// Depois de o driver reiniciar o contexto antigo para de responder; a próxima chamada cria outro. O antigo NÃO é
    /// destruído: ADL2_Main_Control_Destroy nesse estado derrubou o processo nos testes.
    pub fn reset(&mut self) { (self.api, self.failed) = (None, None); }
    fn load(&mut self) -> Option<&Api> {
        if self.api.is_none() && self.failed.is_none_or(|t| t.elapsed() >= RETRY) {
            if self.lib.is_none() { self.lib = load_library(&self.path); }
            self.api = self.lib.and_then(|l| unsafe { open(l) });
            self.waiting = self.api.is_none() && self.lib.is_some();
            self.failed = self.api.is_none().then(Instant::now);
        }
        self.api.as_ref()
    }
    pub fn list(&mut self) -> Vec<Adapter> {
        let Some(a) = self.load() else { return vec![] };
        let mut n = 0;
        if unsafe { (a.count)(a.ctx, &mut n) } != 0 || n <= 0 { return vec![]; }
        let mut buf = vec![0u8; INFO * n as usize];
        for c in buf.chunks_mut(INFO) { c[..4].copy_from_slice(&(INFO as i32).to_le_bytes()); }
        if unsafe { (a.info)(a.ctx, buf.as_mut_ptr().cast(), buf.len() as i32) } != 0 { return vec![]; }
        let mut seen = HashSet::new();
        buf.chunks(INFO).filter_map(|c| {
            let int = |o: usize| i32::from_le_bytes([c[o], c[o + 1], c[o + 2], c[o + 3]]);
            let bus = int(INFO_BUS);
            if seen.contains(&bus) { return None; } // cada saída de vídeo aparece como um "adaptador"; a placa é a mesma
            let pnp: String = c[INFO_PNP..INFO_PNP + 256].iter().take_while(|b| **b != 0).map(|b| char::from(*b).to_ascii_uppercase()).collect();
            let (vendor, dev, sub_device, sub_vendor) = pci(&pnp)?;
            if vendor != 0x1002 { return None; }
            seen.insert(bus);
            let index = int(INFO_INDEX);
            let (mut types, mut valid) = (0, 0);
            let integrated = a.asic.is_some_and(|f| unsafe { f(a.ctx, index, &mut types, &mut valid) } == 0) && types & valid & ASIC_INTEGRATED != 0;
            Some(Adapter { index, integrated, dev, sub_vendor, sub_device })
        }).collect()
    }
    fn transfer(&mut self, adapter: i32, addr: u8, action: i32, offset: u8, data: &mut [u8]) -> bool {
        let Some(a) = self.load() else { return false };
        let mut r = I2c { size: size_of::<I2c>() as i32, line: LINE_OEM, address: i32::from(addr) << 1, offset: offset.into(), action, speed: SPEED_KHZ, data_size: data.len() as i32, data: data.as_mut_ptr() };
        unsafe { (a.i2c)(a.ctx, adapter, &mut r) == 0 }
    }
}
unsafe fn open(l: HMODULE) -> Option<Api> {
    unsafe {
        type Create = unsafe extern "system" fn(unsafe extern "system" fn(i32) -> *mut c_void, i32, *mut Ctx) -> i32;
        type F = unsafe extern "system" fn() -> isize;
        let create = transmute::<F, Create>(GetProcAddress(l, s!("ADL2_Main_Control_Create"))?);
        let mut api = Api {
            ctx: null_mut(),
            count: transmute::<F, unsafe extern "system" fn(Ctx, *mut i32) -> i32>(GetProcAddress(l, s!("ADL2_Adapter_NumberOfAdapters_Get"))?),
            info: transmute::<F, unsafe extern "system" fn(Ctx, *mut c_void, i32) -> i32>(GetProcAddress(l, s!("ADL2_Adapter_AdapterInfo_Get"))?),
            i2c: transmute::<F, unsafe extern "system" fn(Ctx, i32, *mut I2c) -> i32>(GetProcAddress(l, s!("ADL2_Display_WriteAndReadI2C"))?),
            asic: GetProcAddress(l, s!("ADL2_Adapter_ASICFamilyType_Get")).map(|f| transmute::<F, unsafe extern "system" fn(Ctx, i32, *mut i32, *mut i32) -> i32>(f)),
        };
        (create(alloc, 1, &mut api.ctx) == 0 && !api.ctx.is_null()).then_some(api)
    }
}
/// (fabricante, modelo, subsistema, fabricante da placa)
fn pci(s: &str) -> Option<(u16, u16, u16, u16)> {
    let hex = |at: usize| s.get(at..at + 4).and_then(|h| u16::from_str_radix(h, 16).ok());
    let sub = s.rfind("SUBSYS_")?;
    let dev = s[..sub].rfind("DEV_")?;
    let ven = s[..dev].find("VEN_")?;
    Some((hex(ven + 4)?, hex(dev + 4)?, hex(sub + 7)?, hex(sub + 11)?))
}

/// Operações I2C num adaptador. Falso ou None: ninguém respondeu no endereço, ou o driver recusou.
#[derive(Clone)]
pub struct Bus { pub adl: Arc<Mutex<Adl>>, pub adapter: i32 }
impl Bus {
    fn adl(&self) -> MutexGuard<'_, Adl> { self.adl.lock().unwrap_or_else(|e| e.into_inner()) }
    pub fn read_block(&self, addr: u8, reg: u8, n: usize) -> Option<Vec<u8>> { let mut b = vec![0; n]; self.adl().transfer(self.adapter, addr, READ, reg, &mut b).then_some(b) }
    pub fn read_reg(&self, addr: u8, reg: u8) -> Option<u8> { self.read_block(addr, reg, 1).map(|b| b[0]) }
    /// O registrador, quando há, vai como primeiro byte.
    pub fn write(&self, addr: u8, bytes: &[u8]) -> bool { self.adl().transfer(self.adapter, addr, WRITE, 0, &mut bytes.to_vec()) }
}
/// O chip ENE visto pela ADL. Escrita que falha não interrompe a sonda: a leitura seguinte é que decide.
impl Io for Bus {
    fn read_byte(&self, addr: u8) -> Res<Option<u8>> { Ok(self.read_reg(addr, 0)) }
    fn read_byte_data(&self, addr: u8, cmd: u8) -> Res<Option<u8>> { Ok(self.read_reg(addr, cmd)) }
    fn write_word_data(&self, addr: u8, cmd: u8, word: u16) -> Res<()> { let [lo, hi] = word.to_le_bytes(); self.write(addr, &[cmd, lo, hi]); Ok(()) }
    fn write_byte_data(&self, addr: u8, cmd: u8, v: u8) -> Res<()> { self.write(addr, &[cmd, v]); Ok(()) }
    fn write_block_data(&self, addr: u8, cmd: u8, bytes: &[u8]) -> Res<()> { self.write(addr, &[&[cmd, bytes.len() as u8], bytes].concat()); Ok(()) }
}
