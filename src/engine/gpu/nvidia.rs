//! API OFICIAL de iluminação da NVIDIA (NVAPI "Client Illumination Zones"), a mesma do GeForce Experience / NVIDIA app nas
//! Founders Edition e nas parceiras que a implementam. Não escreve em endereços I2C: o driver fala com o controlador de LEDs.
//! Placa sem LEDs responde com 0 zonas, e aí nada é escrito.
//! Estruturas: cabeçalhos públicos da NVAPI (NV_GPU_CLIENT_ILLUM_ZONE_CONTROL_PARAMS_V1).
use super::load_library;
use std::{ffi::c_void, mem::transmute, path::PathBuf, ptr::null_mut};
use windows::{core::s, Win32::System::LibraryLoader::GetProcAddress};

mod id {
    pub const INITIALIZE: u32 = 0x0150E828;
    pub const ENUM_GPUS: u32 = 0xE5AC921F;
    pub const FULL_NAME: u32 = 0xCEEE8E9F;
    pub const PCI_IDS: u32 = 0x2DDFB66E;
    // ClientIllumZones; 0x73C01D58 / 0x57024C62 são os de ClientIllumDevices, com outra estrutura
    pub const GET_CONTROL: u32 = 0x3DBF5764;
    pub const SET_CONTROL: u32 = 0x197D065E;
}
const ZONE: usize = 200; // type(4) + ctrlMode(4) + data(128) + rsvd(64)
const ZONES_MAX: usize = 32;
const HEAD: usize = 76; // version, bDefault, numIllumZonesControl, rsvd(64)
const SIZE: usize = HEAD + ZONES_MAX * ZONE;
const VERSION: u32 = SIZE as u32 | (1 << 16);
const RGB: u32 = 1; // 2 = cor fixa, 4 = cor única
const RGBW: u32 = 3;
const BRIGHTNESS: u8 = 100;

type Gpu = *mut c_void;
type Control = unsafe extern "C" fn(Gpu, *mut u32) -> i32;
struct Api {
    enumerate: unsafe extern "C" fn(*mut Gpu, *mut i32) -> i32,
    name: Option<unsafe extern "C" fn(Gpu, *mut u8) -> i32>,
    pci: Option<unsafe extern "C" fn(Gpu, *mut u32, *mut u32, *mut u32, *mut u32) -> i32>,
    get: Option<Control>, set: Option<Control>,
}
/// Bloco de controle das zonas, em palavras de 32 bits (alinhamento) com acesso por byte.
struct Params([u32; SIZE / 4]);
impl Params {
    fn u32(&mut self, at: usize) -> &mut u32 { &mut self.0[at / 4] }
    fn bytes(&mut self, at: usize, b: &[u8]) { for (i, v) in b.iter().enumerate() { let (w, s) = ((at + i) / 4, (at + i) % 4 * 8); self.0[w] = self.0[w] & !(0xFF << s) | u32::from(*v) << s; } }
}
pub struct Card { pub handle: usize, pub name: String, pub device: u32, pub subsystem: u32, pub zones: Vec<u32> }
impl Card { pub fn has_color(&self) -> bool { self.zones.iter().any(|z| *z == RGB || *z == RGBW) } }

pub struct Nvidia { path: PathBuf, api: Option<Option<Api>> }
impl Nvidia {
    pub fn new(path: PathBuf) -> Self { Self { path, api: None } }
    /// None: sem driver da NVIDIA. Só uma tentativa.
    fn load(&mut self) -> Option<&Api> {
        self.api.get_or_insert_with(|| unsafe {
            let lib = load_library(&self.path)?;
            let query: unsafe extern "C" fn(u32) -> *mut c_void = transmute(GetProcAddress(lib, s!("nvapi_QueryInterface"))?);
            let f = |id| { let p = query(id); (!p.is_null()).then_some(p) };
            let api = Api {
                enumerate: transmute::<*mut c_void, unsafe extern "C" fn(*mut Gpu, *mut i32) -> i32>(f(id::ENUM_GPUS)?),
                name: f(id::FULL_NAME).map(|p| transmute(p)), pci: f(id::PCI_IDS).map(|p| transmute(p)),
                get: f(id::GET_CONTROL).map(|p| transmute(p)), set: f(id::SET_CONTROL).map(|p| transmute(p)),
            };
            let init: unsafe extern "C" fn() -> i32 = transmute(f(id::INITIALIZE)?);
            (init() == 0).then_some(api)
        }).as_ref()
    }
    /// Placas com o que a API de iluminação informa. Só leitura.
    pub fn list(&mut self) -> Vec<Card> {
        let Some(a) = self.load() else { return vec![] };
        let (mut handles, mut count) = ([null_mut(); 64], 0);
        if unsafe { (a.enumerate)(handles.as_mut_ptr(), &mut count) } != 0 { return vec![]; }
        handles.iter().take(count.max(0) as usize).map(|h| {
            let (mut name, mut n) = ([0u8; 64], [0u32; 4]);
            unsafe {
                if let Some(f) = a.name { f(*h, name.as_mut_ptr()); }
                if let Some(f) = a.pci { let [d, s, r, e] = &mut n; f(*h, d, s, r, e); }
            }
            let zones = a.control(*h, false).map(|mut p| (0..p.zones()).map(|i| *p.u32(HEAD + i * ZONE)).collect()).unwrap_or_default();
            Card { handle: *h as usize, name: name.iter().take_while(|b| **b != 0).map(|b| char::from(*b)).collect(), device: n[0], subsystem: n[1], zones }
        }).collect()
    }
    /// Cores por zona (só RGB e RGBW, modo manual). `persist` grava como padrão da placa: só em "Salvar no dispositivo".
    pub fn set_zones(&mut self, handle: usize, colors: &[[u8; 3]], persist: bool) -> bool {
        let Some(a) = self.load() else { return false };
        let (Some(set), Some(mut p)) = (a.set, a.control(handle as Gpu, persist)) else { return false };
        *p.u32(4) = persist.into();
        for i in 0..p.zones() {
            let (o, c) = (HEAD + i * ZONE, colors[i % colors.len()]);
            let kind = *p.u32(o);
            if kind != RGB && kind != RGBW { continue; } // cor fixa / cor única: não muda aqui
            *p.u32(o + 4) = 0; // manual
            p.bytes(o + 8, &c);
            if kind == RGB { p.bytes(o + 11, &[BRIGHTNESS]) } else { p.bytes(o + 11, &[0, BRIGHTNESS]) } // R,G,B,brilho | R,G,B,W,brilho
        }
        unsafe { set(handle as Gpu, p.0.as_mut_ptr()) == 0 }
    }
}
impl Params { fn zones(&mut self) -> usize { (*self.u32(8) as usize).min(ZONES_MAX) } }
impl Api {
    fn control(&self, gpu: Gpu, default: bool) -> Option<Params> {
        let mut p = Params([0; SIZE / 4]);
        *p.u32(0) = VERSION;
        *p.u32(4) = default.into();
        (unsafe { (self.get?)(gpu, p.0.as_mut_ptr()) } == 0).then_some(p)
    }
}
