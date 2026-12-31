//! Processos e janelas abertas: quem está na frente, o que roda, memória e fim de processo. Sem conferência repetida.
use std::path::Path;
use windows::{core::{BOOL, PWSTR}, Win32::{Foundation::*, Graphics::Gdi::*, System::{Diagnostics::ToolHelp::*, ProcessStatus::*, Threading::*}, UI::{Shell::*, WindowsAndMessaging::*}}};

struct Own(HANDLE);
impl Drop for Own { fn drop(&mut self) { unsafe { let _ = CloseHandle(self.0); } } }

/// (pid, pai, nome sem ".exe" em minúsculas) de tudo o que está rodando.
pub fn list() -> Vec<(u32, u32, String)> {
    unsafe {
        let Ok(h) = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) else { return vec![] };
        let h = Own(h);
        let (mut e, mut out) = (PROCESSENTRY32W { dwSize: size_of::<PROCESSENTRY32W>() as u32, ..Default::default() }, vec![]);
        let mut ok = Process32FirstW(h.0, &mut e).is_ok();
        while ok {
            let n = e.szExeFile.iter().position(|c| *c == 0).unwrap_or(e.szExeFile.len());
            let name = String::from_utf16_lossy(&e.szExeFile[..n]).to_lowercase();
            out.push((e.th32ProcessID, e.th32ParentProcessID, name.strip_suffix(".exe").unwrap_or(&name).to_string()));
            ok = Process32NextW(h.0, &mut e).is_ok();
        }
        out
    }
}
/// Caminho completo do .exe; None em processo protegido ou já fechado.
pub fn exe_of(pid: u32) -> Option<String> {
    if pid == 0 { return None; }
    unsafe {
        let h = Own(OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?);
        let (mut b, mut n) = ([0u16; 1024], 1024u32);
        QueryFullProcessImageNameW(h.0, PROCESS_NAME_WIN32, PWSTR(b.as_mut_ptr()), &mut n).ok()?;
        Some(String::from_utf16_lossy(&b[..n as usize]))
    }
}
/// Memória como o Gerenciador de Tarefas mostra: conjunto de trabalho privado.
pub fn private_working_set(pid: u32) -> Option<u64> {
    unsafe {
        let h = Own(OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?);
        let mut c = PROCESS_MEMORY_COUNTERS_EX2 { cb: size_of::<PROCESS_MEMORY_COUNTERS_EX2>() as u32, ..Default::default() };
        if K32GetProcessMemoryInfo(h.0, (&raw mut c).cast(), c.cb).as_bool() { return Some(c.PrivateWorkingSetSize as u64); }
        let mut o = PROCESS_MEMORY_COUNTERS_EX { cb: size_of::<PROCESS_MEMORY_COUNTERS_EX>() as u32, ..Default::default() }; // Windows antigo
        K32GetProcessMemoryInfo(h.0, (&raw mut o).cast(), o.cb).as_bool().then_some(o.PrivateUsage as u64)
    }
}
/// Devolve ao Windows a memória parada de um processo; ela volta conforme é usada.
pub fn trim(pid: u32) -> bool {
    unsafe { OpenProcess(PROCESS_SET_QUOTA | PROCESS_QUERY_INFORMATION, false, pid).is_ok_and(|h| { let h = Own(h); SetProcessWorkingSetSize(h.0, usize::MAX, usize::MAX).is_ok() }) }
}
pub fn pid_of(h: HWND) -> u32 { let mut p = 0; if !h.is_invalid() { unsafe { GetWindowThreadProcessId(h, Some(&mut p)); } } p }
/// Programa da janela da frente.
pub fn foreground() -> (u32, Option<String>) { let p = pid_of(unsafe { GetForegroundWindow() }); (p, exe_of(p)) }

/// Janelas de topo, de cima para baixo, até `f` devolver false.
pub fn each_window(f: &mut dyn FnMut(HWND) -> bool) {
    unsafe extern "system" fn each(h: HWND, l: LPARAM) -> BOOL { unsafe { (*(l.0 as *mut &mut dyn FnMut(HWND) -> bool))(h).into() } }
    let mut f = f;
    unsafe { let _ = EnumWindows(Some(each), LPARAM((&raw mut f) as isize)); }
}
/// Janelas que aparecem no Alt+Tab, uma por programa: (exe, título).
pub fn open_windows(skip: u32) -> Vec<(String, String)> {
    let mut out: Vec<(String, String)> = vec![];
    each_window(&mut |h| unsafe {
        if !IsWindowVisible(h).as_bool() || GetWindow(h, GW_OWNER).is_ok_and(|o| !o.is_invalid()) || GetWindowLongPtrW(h, GWL_EXSTYLE) as u32 & WS_EX_TOOLWINDOW.0 != 0 { return true; }
        let mut b = [0u16; 256];
        let n = GetWindowTextW(h, &mut b);
        let title = String::from_utf16_lossy(&b[..n.max(0) as usize]).trim().to_string();
        let pid = pid_of(h);
        if title.is_empty() || pid == 0 || pid == skip { return true; }
        if let Some(exe) = exe_of(pid) { if !out.iter().any(|x| x.0.eq_ignore_ascii_case(&exe) || x.0.to_lowercase() == exe.to_lowercase()) { out.push((exe, title)); } }
        true
    });
    out
}
/// A janela da frente (de outro programa) cobre por inteiro cada monitor que a nossa área toca?
pub fn behind_fullscreen(own: HWND) -> bool {
    unsafe {
        let (mut c, mut p) = (RECT::default(), POINT::default());
        if GetClientRect(own, &mut c).is_err() || !ClientToScreen(own, &mut p).as_bool() { return false; }
        let area = RECT { left: p.x, top: p.y, right: p.x + c.right, bottom: p.y + c.bottom };
        unsafe extern "system" fn each(_: HMONITOR, _: HDC, r: *mut RECT, l: LPARAM) -> BOOL { unsafe { (*(l.0 as *mut Vec<RECT>)).push(*r); } true.into() }
        let mut all: Vec<RECT> = vec![];
        let _ = EnumDisplayMonitors(None, None, Some(each), LPARAM((&raw mut all) as isize));
        all.retain(|m| area.left < m.right && area.right > m.left && area.top < m.bottom && area.bottom > m.top);
        let front = GetForegroundWindow();
        if all.is_empty() || front.is_invalid() || !IsWindowVisible(front).as_bool() || pid_of(front) == GetCurrentProcessId() { return false; }
        let mut b = [0u16; 256];
        let n = GetClassNameW(front, &mut b);
        if ["Progman", "WorkerW", "Shell_TrayWnd", "Shell_SecondaryTrayWnd"].contains(&String::from_utf16_lossy(&b[..n.max(0) as usize]).as_str()) { return false; }
        let mut r = RECT::default();
        if GetWindowRect(front, &mut r).is_err() || IsZoomed(front).as_bool() { return false; }
        let os_fullscreen = SHQueryUserNotificationState().is_ok_and(|s| s == QUNS_BUSY || s == QUNS_RUNNING_D3D_FULL_SCREEN);
        let framed = GetWindowLongPtrW(front, GWL_STYLE) as u32 & WS_CAPTION.0 == WS_CAPTION.0;
        (!framed || os_fullscreen) && all.iter().all(|m| r.left <= m.left && r.top <= m.top && r.right >= m.right && r.bottom >= m.bottom)
    }
}

/// Avisa quando um processo terminar. Solto (drop): para de vigiar.
pub struct Watch { wait: HANDLE, process: HANDLE, call: *mut Box<dyn Fn() + Send + Sync> }
unsafe impl Send for Watch {}
impl Watch {
    /// None: não deu para abrir o processo (já fechou).
    pub fn new(pid: u32, on_exit: impl Fn() + Send + Sync + 'static) -> Option<Self> {
        unsafe extern "system" fn ended(p: *mut core::ffi::c_void, _: bool) { unsafe { (*(p as *mut Box<dyn Fn() + Send + Sync>))(); } }
        unsafe {
            let process = OpenProcess(PROCESS_SYNCHRONIZE, false, pid).ok()?;
            let call: *mut Box<dyn Fn() + Send + Sync> = Box::into_raw(Box::new(Box::new(on_exit)));
            let mut wait = HANDLE::default();
            if RegisterWaitForSingleObject(&mut wait, process, Some(ended), Some(call.cast()), INFINITE, WT_EXECUTEONLYONCE).is_err() { let _ = CloseHandle(process); drop(Box::from_raw(call)); return None; }
            Some(Self { wait, process, call })
        }
    }
}
impl Drop for Watch {
    fn drop(&mut self) {
        unsafe {
            let _ = UnregisterWaitEx(self.wait, Some(INVALID_HANDLE_VALUE)); // espera um aviso em curso terminar
            let _ = CloseHandle(self.process);
            drop(Box::from_raw(self.call));
        }
    }
}
/// Abre no Windows: pasta no Explorador ou endereço no navegador padrão.
pub fn open(what: &str) { unsafe { ShellExecuteW(None, windows::core::w!("open"), &windows::core::HSTRING::from(what), None, None, SW_SHOWNORMAL); } }
/// Mostra o arquivo selecionado na pasta dele.
pub fn show_item(file: &Path) {
    let f = windows::core::HSTRING::from(file);
    std::thread::spawn(move || unsafe {
        use windows::Win32::System::Com::*;
        let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
        let id = ILCreateFromPathW(&f);
        if !id.is_null() { let _ = SHOpenFolderAndSelectItems(id, None, 0); ILFree(Some(id)); }
        CoUninitialize();
    });
}
fn created(pid: u32) -> Option<u64> {
    unsafe {
        let h = Own(OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?);
        let (mut c, mut e, mut k, mut u) = (FILETIME::default(), FILETIME::default(), FILETIME::default(), FILETIME::default());
        GetProcessTimes(h.0, &mut c, &mut e, &mut k, &mut u).ok()?;
        Some(u64::from(c.dwHighDateTime) << 32 | u64::from(c.dwLowDateTime))
    }
}
/// Memória de um processo e de todos os filhos dele; None se ele não existe.
pub fn tree_memory(root: u32) -> Option<u64> {
    let all = list();
    if !all.iter().any(|p| p.0 == root) { return None; }
    let mut pids = vec![root];
    let mut i = 0;
    while i < pids.len() {
        for (pid, parent, _) in &all {
            if *parent != pids[i] || pids.contains(pid) { continue; }
            // o número do pai é reaproveitado pelo Windows: filho de verdade nasceu depois dele
            if let (Some(a), Some(b)) = (created(pids[i]), created(*pid)) { if b >= a { pids.push(*pid); } }
        }
        i += 1;
    }
    Some(pids.into_iter().filter_map(private_working_set).sum())
}
/// Encerra à força um processo que nós abrimos.
pub fn kill(pid: u32) { unsafe { if let Ok(h) = OpenProcess(PROCESS_TERMINATE, false, pid) { let _ = TerminateProcess(Own(h).0, 1); } } }
