//! `localeCompare`: usa o ICU que vem no Windows, a mesma biblioteca (e regras) do JavaScript do app original.
use std::{cell::RefCell, ffi::{c_char, c_void, CString}, ptr::null, sync::OnceLock};
use windows::{core::{s, w}, Win32::System::LibraryLoader::{GetProcAddress, LoadLibraryExW, LOAD_LIBRARY_SEARCH_SYSTEM32}};

type Open = unsafe extern "C" fn(*const c_char, *mut i32) -> *mut c_void;
type Set = unsafe extern "C" fn(*mut c_void, i32, i32, *mut i32);
type Cmp = unsafe extern "C" fn(*mut c_void, *const u16, i32, *const u16, i32) -> i32;
type Close = unsafe extern "C" fn(*mut c_void);
struct Icu { open: Open, set: Set, cmp: Cmp, close: Close }

fn icu() -> Option<&'static Icu> {
    static ICU: OnceLock<Option<Icu>> = OnceLock::new();
    ICU.get_or_init(|| unsafe {
        let m = LoadLibraryExW(w!("icu.dll"), None, LOAD_LIBRARY_SEARCH_SYSTEM32).or_else(|_| LoadLibraryExW(w!("icuin.dll"), None, LOAD_LIBRARY_SEARCH_SYSTEM32)).ok()?;
        Some(Icu {
            open: std::mem::transmute::<unsafe extern "system" fn() -> isize, Open>(GetProcAddress(m, s!("ucol_open"))?),
            set: std::mem::transmute::<unsafe extern "system" fn() -> isize, Set>(GetProcAddress(m, s!("ucol_setAttribute"))?),
            cmp: std::mem::transmute::<unsafe extern "system" fn() -> isize, Cmp>(GetProcAddress(m, s!("ucol_strcoll"))?),
            close: std::mem::transmute::<unsafe extern "system" fn() -> isize, Close>(GetProcAddress(m, s!("ucol_close"))?),
        })
    }).as_ref()
}

#[derive(PartialEq, Clone, Default)]
pub struct Options { pub locale: String, pub sensitivity: String, pub numeric: bool, pub ignore_punctuation: bool, pub case_first: String }
struct Collator { raw: *mut c_void, opts: Options }
impl Drop for Collator { fn drop(&mut self) { if let Some(i) = icu() { unsafe { (i.close)(self.raw) } } } }
thread_local! { static LAST: RefCell<Option<Collator>> = const { RefCell::new(None) }; }

fn create(i: &Icu, o: &Options) -> Option<Collator> {
    let (mut st, loc) = (0, CString::new(o.locale.as_str()).ok()?);
    let raw = unsafe { (i.open)(if o.locale.is_empty() { null() } else { loc.as_ptr() }, &mut st) };
    if st > 0 || raw.is_null() { return None; }
    let c = Collator { raw, opts: o.clone() };
    let set = |attr, v| { let mut st = 0; unsafe { (i.set)(raw, attr, v, &mut st) } };
    set(4, 17); // normalização ligada, como no V8
    match o.sensitivity.as_str() { "base" => set(5, 0), "accent" => set(5, 1), "case" => { set(5, 0); set(3, 17); } "variant" => set(5, 2), _ => {} }
    if o.numeric { set(7, 17); }
    if o.ignore_punctuation { set(1, 20); }
    match o.case_first.as_str() { "upper" => set(2, 25), "lower" => set(2, 24), _ => {} }
    Some(c)
}

/// -1, 0 ou 1; None se este Windows não tem o ICU.
pub fn compare(a: &str, b: &str, o: &Options) -> Option<i32> {
    let i = icu()?;
    LAST.with_borrow_mut(|last| {
        if last.as_ref().is_none_or(|c| c.opts != *o) { *last = Some(create(i, o)?); }
        let (a, b): (Vec<u16>, Vec<u16>) = (a.encode_utf16().collect(), b.encode_utf16().collect());
        Some(unsafe { (i.cmp)(last.as_ref()?.raw, a.as_ptr(), a.len() as i32, b.as_ptr(), b.len() as i32) })
    })
}
