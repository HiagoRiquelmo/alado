//! Janela por trás dos ícones da área de trabalho.
//! - A mensagem 0x052C mandada ao "Progman" faz o Explorer criar uma janela "WorkerW" atrás dos ícones.
//! - Até o Windows 11 23H2 esse WorkerW é uma janela de topo, irmã da que contém os ícones (SHELLDLL_DefView): a nossa
//!   vira filha dele.
//! - No 24H2 em diante o WorkerW e os ícones ficam DENTRO do Progman: a nossa vira filha do Progman, logo abaixo dos
//!   ícones e acima do WorkerW (que desenha o papel de parede normal).
use crate::base::process::{each_window, pid_of};
use windows::{core::{w, BOOL, PCWSTR}, Win32::{Foundation::*, Graphics::{Dwm::{DwmGetWindowAttribute, DWMWA_CLOAKED}, Gdi::*}, System::Threading::GetCurrentProcessId, UI::{Shell::*, WindowsAndMessaging::*}}};

#[derive(Clone, Copy)]
pub struct Host { parent: HWND, below: Option<HWND>, worker: Option<HWND> }
fn child(parent: HWND, after: Option<HWND>, class: PCWSTR) -> Option<HWND> { unsafe { FindWindowExW(Some(parent), after, class, None).ok().filter(|h| !h.is_invalid()) } }
/// Onde pendurar a janela. Err: chave do texto do erro.
pub fn host() -> Result<Host, &'static str> {
    unsafe {
        let progman = FindWindowW(w!("Progman"), None).ok().filter(|h| !h.is_invalid()).ok_or("wallpaperProc.noProgman")?;
        for (wp, lp) in [(0xD, 1), (0, 0)] { SendMessageTimeoutW(progman, 0x052C, WPARAM(wp), LPARAM(lp), SMTO_NORMAL, 1000, None); }
        if let Some(inner) = child(progman, None, w!("WorkerW")) { return Ok(Host { parent: progman, below: child(progman, None, w!("SHELLDLL_DefView")), worker: Some(inner) }); }
        // antes do 24H2: o WorkerW que vem logo depois da janela que contém os ícones
        let mut worker = None;
        each_window(&mut |h| { if child(h, None, w!("SHELLDLL_DefView")).is_some() { worker = FindWindowExW(None, Some(h), w!("WorkerW"), None).ok().filter(|h| !h.is_invalid()); } true });
        worker.map(|parent| Host { parent, below: None, worker: None }).ok_or("wallpaperProc.noWorker")
    }
}
/// Pendura a janela atrás dos ícones, no retângulo (pixels da tela) dado.
pub fn attach(h: HWND, r: &RECT, hidden: bool) -> Result<Host, &'static str> {
    let to = host()?;
    unsafe {
        let style = GetWindowLongPtrW(h, GWL_STYLE) as u32;
        SetWindowLongPtrW(h, GWL_STYLE, ((style & !WS_POPUP.0) | WS_CHILD.0) as isize);
        let _ = SetParent(h, Some(to.parent));
    }
    place(h, r, &to, hidden);
    Ok(to)
}
/// `hidden`: logo ABAIXO do papel de parede do Windows, já do tamanho certo e tocando, até o primeiro quadro estar pronto:
/// ele aparece sem a tela piscar. Sem WorkerW separado (Windows antigo) não há onde esconder: entra direto.
pub fn place(h: HWND, r: &RECT, to: &Host, hidden: bool) {
    unsafe {
        let hide = to.worker.filter(|_| hidden);
        // coordenadas dentro do pai começam no canto da tela virtual (pode ser negativo com vários monitores)
        let (vx, vy) = (GetSystemMetrics(SM_XVIRTUALSCREEN), GetSystemMetrics(SM_YVIRTUALSCREEN));
        let _ = SetWindowPos(h, hide.or(to.below).or(Some(HWND_TOP)), r.left - vx, r.top - vy, r.right - r.left, r.bottom - r.top, SWP_NOACTIVATE | SWP_SHOWWINDOW | SWP_FRAMECHANGED);
        if let (Some(w), None) = (to.worker, hide) { let _ = SetWindowPos(w, Some(h), 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE); }
    }
}
/// A janela ainda cobre o monitor? (o Explorer reiniciado ou uma troca de resolução desfazem tudo)
pub fn covers(h: HWND, r: &RECT) -> bool {
    let (mut c, mut p) = (RECT::default(), POINT::default());
    unsafe { GetClientRect(h, &mut c).is_ok() && ClientToScreen(h, &mut p).as_bool() && RECT { left: p.x, top: p.y, right: p.x + c.right, bottom: p.y + c.bottom } == *r }
}
/// Retângulo de cada monitor, em pixels reais.
pub fn monitors() -> Vec<RECT> {
    unsafe extern "system" fn each(_: HMONITOR, _: HDC, r: *mut RECT, l: LPARAM) -> BOOL { unsafe { (*(l.0 as *mut Vec<RECT>)).push(*r); } true.into() }
    let mut all: Vec<RECT> = vec![];
    unsafe { let _ = EnumDisplayMonitors(None, None, Some(each), LPARAM((&raw mut all) as isize)); }
    all
}

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Mode { /** só jogo ou vídeo em tela cheia */ Fullscreen, /** também uma janela maximizada */ Covered }
pub struct Info { pub rect: RECT, pub framed: bool, pub zoomed: bool }
fn info(h: HWND) -> Option<Info> {
    let mut rect = RECT::default();
    unsafe { GetWindowRect(h, &mut rect).ok()?; Some(Info { rect, framed: GetWindowLongPtrW(h, GWL_STYLE) as u32 & WS_CAPTION.0 == WS_CAPTION.0, zoomed: IsZoomed(h).as_bool() }) }
}
/// Índices dos monitores que uma janela esconde por inteiro. `os_fullscreen`: o Windows avisou que há um app em tela
/// cheia; só vale para a janela da frente.
pub fn coverage(i: &Info, monitors: &[RECT], mode: Mode, os_fullscreen: bool) -> Vec<usize> {
    let r = &i.rect;
    let (cx, cy) = (f64::from(r.left + r.right) / 2.0, f64::from(r.top + r.bottom) / 2.0);
    let home = monitors.iter().position(|m| cx >= f64::from(m.left) && cx < f64::from(m.right) && cy >= f64::from(m.top) && cy < f64::from(m.bottom));
    monitors.iter().enumerate().filter(|(n, m)| {
        let spans = r.left <= m.left && r.top <= m.top && r.right >= m.right && r.bottom >= m.bottom;
        (spans && (!i.framed || os_fullscreen) && !i.zoomed) || (home == Some(*n) && (os_fullscreen || (mode == Mode::Covered && i.zoomed)))
    }).map(|x| x.0).collect()
}
fn class(h: HWND) -> String { let mut b = [0u16; 256]; let n = unsafe { GetClassNameW(h, &mut b) }; String::from_utf16_lossy(&b[..n.max(0) as usize]) }
fn is_desktop(c: &str) -> bool { ["Progman", "WorkerW", "Shell_TrayWnd", "Shell_SecondaryTrayWnd"].contains(&c) }
/// Janela de trás que esconde mesmo o que está embaixo? Ficam de fora as minimizadas, as camufladas pelo Windows (outra área
/// de trabalho virtual, app da Loja suspenso) e as camadas transparentes do tamanho da tela (sobreposições, gravadores).
fn hides_below(h: HWND) -> bool {
    unsafe {
        if IsIconic(h).as_bool() { return false; }
        let ex = GetWindowLongPtrW(h, GWL_EXSTYLE) as u32;
        if ex & (WS_EX_TRANSPARENT | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE).0 != 0 || (ex & WS_EX_LAYERED.0 != 0 && !IsZoomed(h).as_bool()) { return false; }
        let mut cloaked = 0u32;
        !(DwmGetWindowAttribute(h, DWMWA_CLOAKED, (&raw mut cloaked).cast(), 4).is_ok() && cloaked != 0)
    }
}
/// Monitores escondidos por inteiro. Olha todas as janelas, não só a da frente: com um vídeo em tela cheia atrás, clicar
/// numa janela pequena por cima não mostra a área de trabalho.
pub fn covered(monitors: &[RECT], mode: Mode) -> Vec<bool> {
    let mut out = vec![false; monitors.len()];
    unsafe {
        let own = GetCurrentProcessId();
        let front = GetForegroundWindow();
        if !front.is_invalid() && IsWindowVisible(front).as_bool() && !is_desktop(&class(front)) && pid_of(front) != own {
            let full = SHQueryUserNotificationState().is_ok_and(|s| s == QUNS_BUSY || s == QUNS_RUNNING_D3D_FULL_SCREEN);
            if let Some(i) = info(front) { for n in coverage(&i, monitors, mode, full) { out[n] = true; } }
        }
        if out.iter().all(|c| *c) { return out; }
        each_window(&mut |h| {
            if h == front || !IsWindowVisible(h).as_bool() { return true; }
            let c = class(h);
            // "Mostrar área de trabalho" (Win+D) sobe a área de trabalho: o que está abaixo dela não esconde nada
            if c == "Progman" || (c == "WorkerW" && child(h, None, w!("SHELLDLL_DefView")).is_some()) { return false; }
            if is_desktop(&c) || !hides_below(h) || pid_of(h) == own { return true; }
            if let Some(i) = info(h) { for n in coverage(&i, monitors, mode, false) { out[n] = true; } }
            !out.iter().all(|c| *c)
        });
    }
    out
}
/// Faz o Windows redesenhar o papel de parede normal, depois que a nossa janela some.
pub fn refresh() {
    let mut b = [0u16; 520];
    unsafe {
        if SystemParametersInfoW(SPI_GETDESKWALLPAPER, b.len() as u32, Some(b.as_mut_ptr().cast()), SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS(0)).is_err() { return; }
        let _ = SystemParametersInfoW(SPI_SETDESKWALLPAPER, 0, Some(b.as_mut_ptr().cast()), SPIF_SENDCHANGE);
    }
}
