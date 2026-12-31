//! nvapi64.dll e atiadlxx.dll falsas, numa DLL só: placas e chips de LED simulados, com registro de cada chamada. Nada toca o
//! hardware. rustc --edition 2021 -O --crate-type cdylib driver_falso.rs  (--cfg antigo: driver AMD sem ASICFamilyType)
#![allow(non_snake_case, clippy::missing_safety_doc)]
use std::{collections::HashMap, ffi::{c_char, c_void, CStr}, fmt::Write, sync::Mutex};

#[derive(Clone)]
enum Chip { Regs(HashMap<u8, Vec<u8>>), Ene { mem: HashMap<u16, u8>, ptr: u16 }, Giga(Vec<u8>) }
struct Nv { name: String, dev: u32, sub: u32, zones: Vec<u32> }
#[derive(Default)]
struct Sim { log: String, nv: Vec<Nv>, nv_init: i32, no_illum: bool, get_fail: i32, set_fail: i32, enum_fail: i32, adapters: Vec<(i32, i32, String, i32)>, chips: HashMap<(i32, u8), Chip>, fail: HashMap<i32, i32>, create_fail: i32, contexts: usize }
static SIM: Mutex<Option<Sim>> = Mutex::new(None);
fn sim<T>(f: impl FnOnce(&mut Sim) -> T) -> T { f(SIM.lock().unwrap().get_or_insert_with(Sim::default)) }
fn hex(b: &[u8]) -> String { b.iter().fold(String::new(), |mut s, x| { let _ = write!(s, "{x:02x}"); s }) }
fn hash(b: &[u8]) -> u64 { b.iter().fold(0xcbf29ce484222325, |h, x| (h ^ u64::from(*x)).wrapping_mul(0x100000001b3)) }
/// Uma falha a menos na conta (-1 = sempre).
fn tick(n: &mut i32) -> bool { if *n > 0 { *n -= 1; true } else { *n < 0 } }

#[no_mangle] pub unsafe extern "C" fn sim_cmd(s: *const c_char) {
    let s = CStr::from_ptr(s).to_str().unwrap();
    let p: Vec<&str> = s.split('|').collect();
    let n = |i: usize| p[i].parse::<i32>().unwrap();
    let h = |i: usize| u32::from_str_radix(p[i], 16).unwrap();
    let list = |i: usize| p[i].split(',').filter(|x| !x.is_empty()).map(|x| u32::from_str_radix(x, 16).unwrap()).collect::<Vec<_>>();
    sim(|m| match p[0] {
        "mark" => { let _ = writeln!(m.log, "#{}", p[1]); }
        "nv" => m.nv.push(Nv { name: p[1].into(), dev: h(2), sub: h(3), zones: list(4) }),
        "nvclear" => m.nv.clear(), "nvinit" => m.nv_init = n(1), "noillum" => m.no_illum = true,
        "getfail" => m.get_fail = n(1), "setfail" => m.set_fail = n(1), "enumfail" => m.enum_fail = n(1),
        "amd" => m.adapters.push((n(1), n(2), p[3].into(), n(4))), "amdclear" => { m.adapters.clear(); m.chips.clear(); }
        "createfail" => m.create_fail = n(1), "fail" => { m.fail.insert(n(1), n(2)); }
        "nochip" => { m.chips.remove(&(n(1), h(2) as u8)); }
        // regs|adaptador|endereço|reg=bytes;reg=bytes
        "regs" => { let r = p[3].split(';').filter(|x| !x.is_empty()).map(|x| { let (a, b) = x.split_once('=').unwrap(); (u8::from_str_radix(a, 16).unwrap(), (0..b.len() / 2).map(|i| u8::from_str_radix(&b[i * 2..i * 2 + 2], 16).unwrap()).collect()) }).collect(); m.chips.insert((n(1), h(2) as u8), Chip::Regs(r)); }
        // ene|adaptador|endereço|versão|texto em 0x1030|LEDs em 02|LEDs em 03
        "ene" => {
            let mut mem = HashMap::new();
            for (at, t) in [(0x1000u16, p[3]), (0x1030, p[4])] { for i in 0..16 { mem.insert(at + i, t.as_bytes().get(usize::from(i)).copied().unwrap_or(0)); } }
            for i in 0..64u16 { mem.insert(0x1C00 + i, (i * 7) as u8); }
            mem.insert(0x1C02, n(5) as u8); mem.insert(0x1C03, n(6) as u8);
            m.chips.insert((n(1), h(2) as u8), Chip::Ene { mem, ptr: 0 });
        }
        "giga" => { m.chips.insert((n(1), h(2) as u8), Chip::Giga(list(3).into_iter().map(|x| x as u8).collect())); }
        _ => panic!("{s}"),
    })
}
#[no_mangle] pub unsafe extern "C" fn sim_take(out: *mut u8, cap: i32) -> i32 {
    sim(|m| { let n = m.log.len().min(cap as usize); std::ptr::copy_nonoverlapping(m.log.as_ptr(), out, n); m.log.drain(..n); n as i32 })
}

// ---- NVIDIA
const SIZE: usize = 76 + 32 * 200;
fn gpu(h: *mut c_void) -> usize { h as usize - 0x1000 }
unsafe extern "C" fn nv_init() -> i32 { sim(|m| { m.log += "nv init\n"; m.nv_init }) }
unsafe extern "C" fn nv_enum(h: *mut *mut c_void, n: *mut i32) -> i32 { sim(|m| { m.log += "nv enum\n"; if tick(&mut m.enum_fail) { return -1; } for i in 0..m.nv.len() { *h.add(i) = (0x1000 + i) as *mut c_void; } *n = m.nv.len() as i32; 0 }) }
unsafe extern "C" fn nv_name(h: *mut c_void, out: *mut u8) -> i32 { sim(|m| { let g = gpu(h); let _ = writeln!(m.log, "nv{g} name"); let b = m.nv[g].name.as_bytes(); std::ptr::copy_nonoverlapping(b.as_ptr(), out, b.len()); *out.add(b.len()) = 0; *out.add(b.len() + 1) = b'x'; 0 }) }
unsafe extern "C" fn nv_pci(h: *mut c_void, a: *mut u32, b: *mut u32, c: *mut u32, d: *mut u32) -> i32 { sim(|m| { let g = gpu(h); let _ = writeln!(m.log, "nv{g} pci"); (*a, *b, *c, *d) = (m.nv[g].dev, m.nv[g].sub, 0xA1, 7); 0 }) }
unsafe extern "C" fn nv_get(h: *mut c_void, p: *mut u8) -> i32 {
    let b = std::slice::from_raw_parts_mut(p, SIZE);
    sim(|m| {
        let g = gpu(h); let _ = writeln!(m.log, "nv{g} get {} {:x}", hex(&b[..12]), hash(b));
        if tick(&mut m.get_fail) { return -9; }
        let z = m.nv[g].zones.clone();
        b[8..12].copy_from_slice(&(z.len() as u32).to_le_bytes());
        for i in 12..SIZE { b[i] = (i * 31 + g) as u8; } // lixo em tudo: o que não é da cor tem de voltar igual
        for (i, t) in z.iter().take(32).enumerate() { b[76 + i * 200..80 + i * 200].copy_from_slice(&t.to_le_bytes()); }
        0
    })
}
unsafe extern "C" fn nv_set(h: *mut c_void, p: *mut u8) -> i32 {
    let b = std::slice::from_raw_parts(p, SIZE);
    sim(|m| { let g = gpu(h); let zones: Vec<String> = (0..m.nv[g].zones.len().min(32)).map(|i| hex(&b[76 + i * 200..76 + i * 200 + 16])).collect(); let _ = writeln!(m.log, "nv{g} set {} {} {:x}", hex(&b[..12]), zones.join(" "), hash(b)); if tick(&mut m.set_fail) { -1 } else { 0 } })
}
#[no_mangle] pub unsafe extern "C" fn nvapi_QueryInterface(id: u32) -> *mut c_void {
    let no = sim(|m| m.no_illum);
    match id { 0x0150E828 => nv_init as *mut c_void, 0xE5AC921F => nv_enum as *mut c_void, 0xCEEE8E9F => nv_name as *mut c_void, 0x2DDFB66E => nv_pci as *mut c_void, 0x3DBF5764 if !no => nv_get as *mut c_void, 0x197D065E if !no => nv_set as *mut c_void, _ => std::ptr::null_mut() }
}

// ---- AMD
#[repr(C)] pub struct I2c { size: i32, line: i32, address: i32, offset: i32, action: i32, speed: i32, len: i32, data: *mut u8 }
type Alloc = unsafe extern "system" fn(i32) -> *mut c_void;
#[no_mangle] pub unsafe extern "system" fn ADL2_Main_Control_Create(cb: Alloc, connected: i32, ctx: *mut *mut c_void) -> i32 {
    let ok = sim(|m| { let _ = writeln!(m.log, "adl create {connected}"); !tick(&mut m.create_fail) });
    if !ok { return -1; }
    let p = cb(64) as *mut u8; for i in 0..64 { *p.add(i) = 1; } // a memória pedida tem de servir
    sim(|m| { m.contexts += 1; *ctx = (0x5000 + m.contexts) as *mut c_void; }); 0
}
fn ctx(c: *mut c_void) -> usize { c as usize - 0x5000 }
#[no_mangle] pub unsafe extern "system" fn ADL2_Adapter_NumberOfAdapters_Get(c: *mut c_void, n: *mut i32) -> i32 { sim(|m| { let _ = writeln!(m.log, "adl count ctx{}", ctx(c)); *n = m.adapters.len() as i32; 0 }) }
#[no_mangle] pub unsafe extern "system" fn ADL2_Adapter_AdapterInfo_Get(c: *mut c_void, p: *mut u8, size: i32) -> i32 {
    let b = std::slice::from_raw_parts_mut(p, size as usize);
    sim(|m| {
        let _ = writeln!(m.log, "adl info ctx{} {size} {:x}", ctx(c), hash(b));
        for (a, o) in m.adapters.iter().zip(b.chunks_mut(1572)) { o[4..8].copy_from_slice(&a.0.to_le_bytes()); o[264..268].copy_from_slice(&a.1.to_le_bytes()); o[276..280].copy_from_slice(&1002i32.to_le_bytes()); o[1312..1312 + a.2.len()].copy_from_slice(a.2.as_bytes()); }
        0
    })
}
#[cfg(not(antigo))]
#[no_mangle] pub unsafe extern "system" fn ADL2_Adapter_ASICFamilyType_Get(c: *mut c_void, i: i32, t: *mut i32, v: *mut i32) -> i32 { sim(|m| { let _ = writeln!(m.log, "adl asic ctx{} {i}", ctx(c)); (*t, *v) = (m.adapters.iter().find(|a| a.0 == i).unwrap().3, 0xFFFF); 0 }) }
#[no_mangle] pub unsafe extern "system" fn ADL2_Display_WriteAndReadI2C(c: *mut c_void, i: i32, r: *mut I2c) -> i32 {
    let r = &mut *r;
    let b = std::slice::from_raw_parts_mut(r.data, r.len as usize);
    sim(|m| {
        let _ = writeln!(m.log, "i2c{i} ctx{} {} {} {:x} {:x} {} {} {}", ctx(c), r.size, r.line, r.address, r.offset, r.action, r.speed, hex(b));
        if m.fail.get_mut(&i).is_some_and(tick) { return -1; }
        let Some(chip) = m.chips.get_mut(&(i, (r.address >> 1) as u8)) else { return -1 };
        let reg = r.offset as u8;
        match (chip, r.action) {
            (Chip::Regs(x), 1) => match x.get(&reg) { Some(v) => for (k, o) in b.iter_mut().enumerate() { *o = v.get(k).copied().unwrap_or(0xEE); }, None => return -1 },
            (Chip::Regs(x), _) => { x.insert(b[0], b[1..].to_vec()); }
            (Chip::Giga(v), 1) => for (k, o) in b.iter_mut().enumerate() { *o = v[k]; },
            (Chip::Giga(_), _) => {}
            (Chip::Ene { mem, ptr }, 1) => b[0] = match reg { 0x81 => mem.get(ptr).copied().unwrap_or(0), 0xA0..=0xAF => reg - 0xA0, _ => 0 },
            (Chip::Ene { mem, ptr }, _) => match b[0] { 0 => *ptr = u16::from_be_bytes([b[1], b[2]]), 1 => { mem.insert(*ptr, b[1]); *ptr += 1; } 3 => for v in &b[2..] { mem.insert(*ptr, *v); *ptr += 1; }, _ => return -1 },
        }
        0
    })
}
