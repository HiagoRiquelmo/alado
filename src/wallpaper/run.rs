//! O processo do papel de parede: roda separado do app, com uma janela por monitor atrás dos ícones. O app o inicia com
//! --alado-wallpaper=<config em base64> e o encerra apagando o arquivo de controle (runFile). Também sai se o app cair.
//! Pausa sozinho quando um jogo ou vídeo em tela cheia esconde a área de trabalho, mesmo com outra janela por cima.
use super::{browser::Browser, desktop::{self, Host, Mode}, player::{Player, Told, What}};
use crate::base::{b64, files, i18n::I18n, js, process::Watch, transform::Transform};
use serde_json::Value;
use std::{cell::Cell, io::Write, path::{Path, PathBuf}, sync::mpsc::{channel, Receiver, Sender}};
use windows::{core::{w, HSTRING, PCWSTR}, Win32::{Foundation::*, Graphics::Gdi::*, Storage::FileSystem::*, System::{Com::*, LibraryLoader::GetModuleHandleW, Threading::*}, UI::{Accessibility::*, HiDpi::*, WindowsAndMessaging::*}}};

pub enum Msg { Ready(u64), Unsupported(u64), Check, ParentGone }
const SYNC: usize = 1; const DOG: usize = 2; const CHECK: usize = 3; const SOON: usize = 4; const REBUILD: usize = 5; const LATE: usize = 6;
struct Win { id: u64, h: HWND, rect: RECT, host: Option<Host>, player: Option<Player>, browser: Option<Browser>, paused: bool, shown: bool }
struct Papel { root: PathBuf, data: PathBuf, what: What, pause_full: bool, mode: Mode, run: PathBuf, tr_file: PathBuf, tr_raw: String, lang: String, tx: Sender<Msg>, ctl: HWND, wins: Vec<Win>, next: u64, fails: u32 }
thread_local! { static CTL: Cell<HWND> = Cell::new(HWND::default()); }

unsafe extern "system" fn ctl_proc(h: HWND, m: u32, w: WPARAM, l: LPARAM) -> LRESULT {
    unsafe {
        // monitor ligado, desligado ou com outra resolução ou escala: recria tudo depois que a rajada de avisos passa
        if m == WM_DISPLAYCHANGE { SetTimer(Some(h), REBUILD, 800, None); }
        DefWindowProcW(h, m, w, l)
    }
}
unsafe extern "system" fn plain(h: HWND, m: u32, w: WPARAM, l: LPARAM) -> LRESULT { unsafe { DefWindowProcW(h, m, w, l) } }
unsafe extern "system" fn on_event(_: HWINEVENTHOOK, e: u32, h: HWND, object: i32, _: i32, _: u32, _: u32) {
    unsafe {
        if e == EVENT_OBJECT_LOCATIONCHANGE && (object != 0 || h != GetForegroundWindow()) { return; } // só a própria janela da frente
        SetTimer(Some(CTL.get()), SOON, 30, None); // eventos vêm em rajada
    }
}
fn say(s: &str) { let mut o = std::io::stdout().lock(); let _ = writeln!(o, "{s}"); let _ = o.flush(); }

/// `arg`: a configuração em base64. Devolve o código de saída.
pub fn run(root: &Path, arg: &str) -> i32 {
    let c: Value = serde_json::from_slice(&b64::decode(arg)).unwrap_or_default();
    let s = |k: &str| c[k].as_str().unwrap_or("").to_string();
    if s("file").is_empty() || s("runFile").is_empty() { return 1; }
    unsafe {
        let _ = SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
        let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE);
        let inst: HINSTANCE = GetModuleHandleW(None).unwrap_or_default().into();
        for (n, p) in [(w!("AladoPapelControle"), ctl_proc as unsafe extern "system" fn(_, _, _, _) -> _), (w!("AladoPapel"), plain as _)] {
            RegisterClassExW(&WNDCLASSEXW { cbSize: size_of::<WNDCLASSEXW>() as u32, lpfnWndProc: Some(p), hInstance: inst, lpszClassName: n, hbrBackground: HBRUSH(GetStockObject(BLACK_BRUSH).0), ..Default::default() });
        }
        let Ok(ctl) = CreateWindowExW(WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE, w!("AladoPapelControle"), PCWSTR::null(), WS_POPUP, 0, 0, 0, 0, None, None, Some(inst), None) else { return 1 };
        CTL.set(ctl);
        let (tx, rx) = channel();
        let parent = js::to_number(c.get("parentPid")) as u32;
        let (t2, at) = (tx.clone(), GetCurrentThreadId());
        let _watch = Watch::new(parent, move || { let _ = t2.send(Msg::ParentGone); let _ = PostThreadMessageW(at, WM_NULL, WPARAM(0), LPARAM(0)); });
        if _watch.is_none() { return 0; }
        let run_file = PathBuf::from(s("runFile"));
        watch_dir(run_file.parent().unwrap_or(Path::new(".")), tx.clone(), at);
        let tr_file = PathBuf::from(s("transformFile"));
        let tr_raw = files::read_text(&tr_file).unwrap_or_default();
        let fit = match s("fit").as_str() { "contain" => "contain", "fill" => "fill", _ => "cover" };
        let what = What { file: s("file").into(), video: js::truthy(c.get("video")), fit: fit.into(), transform: Transform::from(&serde_json::from_str(&tr_raw).unwrap_or_default()) };
        let mut p = Papel { root: root.into(), data: PathBuf::from(s("dataDir")).join("papel-de-parede"), what, pause_full: js::truthy(c.get("pauseFullscreen")), mode: if js::truthy(c.get("pauseMaximized")) { Mode::Covered } else { Mode::Fullscreen }, run: run_file, tr_file, tr_raw, lang: s("lang"), tx, ctl, wins: vec![], next: 1, fails: 0 };
        // reage na hora à troca de janela (minimizar, Win+D, alt+tab, maximizar); a conferência a cada 5 s só cobre algum evento perdido
        let hooks = [(EVENT_SYSTEM_FOREGROUND, EVENT_SYSTEM_FOREGROUND), (EVENT_SYSTEM_MINIMIZESTART, EVENT_SYSTEM_MINIMIZEEND), (EVENT_OBJECT_LOCATIONCHANGE, EVENT_OBJECT_LOCATIONCHANGE)]
            .map(|(a, b)| SetWinEventHook(a, b, None, Some(on_event), 0, 0, WINEVENT_OUTOFCONTEXT | WINEVENT_SKIPOWNPROCESS));
        for (id, ms) in [(SYNC, 5000), (DOG, 3000), (CHECK, 2000)] { SetTimer(Some(ctl), id, ms, None); }
        let code = p.create().err().unwrap_or_else(|| p.serve(&rx));
        for h in hooks { let _ = UnhookWinEvent(h); }
        code
    }
}
/// A pasta de dados mudou (o app pediu para sair, ou mudou o ajuste da imagem).
fn watch_dir(dir: &Path, tx: Sender<Msg>, thread: u32) {
    let dir = HSTRING::from(dir);
    std::thread::spawn(move || unsafe {
        let Ok(h) = FindFirstChangeNotificationW(&dir, false, FILE_NOTIFY_CHANGE_FILE_NAME | FILE_NOTIFY_CHANGE_LAST_WRITE) else { return };
        while WaitForSingleObject(h, INFINITE) == WAIT_OBJECT_0 {
            if tx.send(Msg::Check).is_err() { return; }
            let _ = PostThreadMessageW(thread, WM_NULL, WPARAM(0), LPARAM(0));
            if FindNextChangeNotification(h).is_err() { return; }
        }
    });
}
type Step = Result<(), i32>; // Err: sair com este código
impl Papel {
    fn serve(&mut self, rx: &Receiver<Msg>) -> i32 {
        loop {
            // pela fila própria: uma espera do WebView2 no meio não perde nenhum aviso
            while let Ok(m) = rx.try_recv() { if let Err(c) = self.message(m) { return c; } }
            let mut m = MSG::default();
            unsafe {
                if !GetMessageW(&mut m, None, 0, 0).as_bool() { self.cleanup(true); return 0; }
                if m.hwnd == self.ctl && m.message == WM_TIMER { if let Err(c) = self.timer(m.wParam.0) { return c; } } else { let _ = TranslateMessage(&m); DispatchMessageW(&m); }
            }
        }
    }
    fn message(&mut self, m: Msg) -> Step {
        match m {
            Msg::Ready(id) => self.reveal(id),
            Msg::Unsupported(id) => self.browser(id),
            Msg::Check => return self.check(),
            Msg::ParentGone => { self.cleanup(true); return Err(0); }
        }
        Ok(())
    }
    fn timer(&mut self, id: usize) -> Step {
        let once = || unsafe { let _ = KillTimer(Some(self.ctl), id); };
        match id {
            SYNC => self.sync_pause(),
            SOON => { once(); self.sync_pause(); }
            DOG => return self.watchdog(),
            CHECK => return self.check(),
            REBUILD => { once(); self.wins.clear_all(); return self.create(); }
            // o aviso do primeiro quadro não veio em 6 s: aparece assim mesmo
            LATE => { once(); for id in self.wins.iter().map(|w| w.id).collect::<Vec<_>>() { self.reveal(id); } }
            _ => {}
        }
        Ok(())
    }
    fn rebuild(&self) { unsafe { SetTimer(Some(self.ctl), REBUILD, 800, None); } }
    fn create(&mut self) -> Step {
        for rect in desktop::monitors() {
            let Ok(h) = (unsafe { CreateWindowExW(WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW, w!("AladoPapel"), PCWSTR::null(), WS_POPUP, rect.left, rect.top, rect.right - rect.left, rect.bottom - rect.top, None, None, None, None) }) else { continue };
            let id = self.next;
            self.next += 1;
            self.wins.push(Win { id, h, rect, host: None, player: None, browser: None, paused: false, shown: false });
        }
        for i in 0..self.wins.len() {
            match desktop::attach(self.wins[i].h, &self.wins[i].rect, true) {
                Ok(host) => self.wins[i].host = Some(host),
                Err(e) => {
                    // o Explorer está abrindo ou reiniciando e ainda não tem a camada dos ícones: espera por ele (até ~8 s)
                    self.fails += 1;
                    if self.fails < 10 { self.rebuild(); return Ok(()); }
                    say(&format!("erro {}", I18n::new(&self.root.join("src").join("locales"), &self.lang).t(e)));
                    self.cleanup(true);
                    return Err(1);
                }
            }
        }
        self.fails = 0;
        for w in &mut self.wins {
            let (id, tx, at) = (w.id, self.tx.clone(), unsafe { GetCurrentThreadId() });
            w.player = Some(Player::new(w.h, super::gpu::width(&w.rect), super::gpu::height(&w.rect), self.what.clone(), move |t| {
                let _ = tx.send(match t { Told::Ready => Msg::Ready(id), Told::Unsupported => Msg::Unsupported(id) });
                unsafe { let _ = PostThreadMessageW(at, WM_NULL, WPARAM(0), LPARAM(0)); }
            }));
        }
        unsafe { SetTimer(Some(self.ctl), LATE, 6000, None); }
        self.sync_pause();
        Ok(())
    }
    /// O tocador nativo não abre este arquivo: a página do app original toca no lugar dele, na mesma janela.
    fn browser(&mut self, id: u64) {
        let Some(i) = self.wins.iter().position(|w| w.id == id) else { return };
        self.wins[i].player = None;
        let (tx, at) = (self.tx.clone(), unsafe { GetCurrentThreadId() });
        let w = &self.wins[i];
        match Browser::open(w.h, &w.rect, &self.root, &self.data, &self.what, &self.tr_raw, move || { let _ = tx.send(Msg::Ready(id)); unsafe { let _ = PostThreadMessageW(at, WM_NULL, WPARAM(0), LPARAM(0)); } }) {
            Ok(b) => { if w.paused { b.pause(true); } self.wins[i].browser = Some(b); }
            Err(e) => { eprintln!("WebView2: {e}"); self.reveal(id); }
        }
    }
    /// Primeiro quadro pronto: a janela sobe para logo abaixo dos ícones. Com todas à vista, avisa o app ("pronto"), que só
    /// então fecha o papel de parede anterior.
    fn reveal(&mut self, id: u64) {
        let Some(w) = self.wins.iter_mut().find(|w| w.id == id && !w.shown) else { return };
        let Some(host) = &w.host else { return };
        w.shown = true;
        desktop::place(w.h, &w.rect, host, false);
        if self.wins.iter().all(|w| w.shown) { say("pronto"); }
    }
    /// A cada 3 s: as janelas continuam inteiras atrás dos ícones? (o Explorer reiniciado destrói a camada)
    fn watchdog(&mut self) -> Step {
        if self.wins.iter().any(|w| unsafe { !IsWindow(Some(w.h)).as_bool() }) { self.rebuild(); return Ok(()); }
        for w in &mut self.wins {
            if w.host.is_none() || desktop::covers(w.h, &w.rect) { continue; }
            match desktop::attach(w.h, &w.rect, !w.shown) { Ok(h) => w.host = Some(h), Err(_) => { unsafe { SetTimer(Some(self.ctl), REBUILD, 800, None); } return Ok(()); } }
        }
        Ok(())
    }
    /// Monitor escondido: a janela dele para e mantém o último quadro na tela.
    fn sync_pause(&mut self) {
        let hidden = if self.pause_full { desktop::covered(&self.wins.iter().map(|w| w.rect).collect::<Vec<_>>(), self.mode) } else { vec![false; self.wins.len()] };
        for (w, want) in self.wins.iter_mut().zip(hidden) {
            if w.paused == want { continue; }
            w.paused = want;
            if let Some(p) = &w.player { p.pause(want); }
            if let Some(b) = &w.browser { b.pause(want); }
        }
    }
    fn check(&mut self) -> Step {
        match std::fs::read(&self.run) {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => { self.cleanup(true); return Err(0); }
            // troca de papel de parede: o novo já está na tela por cima deste; sai sem redesenhar o fundo do Windows
            Ok(b) if b == b"handoff" => { self.cleanup(false); let _ = std::fs::remove_file(&self.run); return Err(0); }
            _ => {}
        }
        let tr = files::read_text(&self.tr_file).unwrap_or_default();
        if tr.is_empty() || tr == self.tr_raw { return Ok(()); }
        self.tr_raw = tr;
        let Ok(v) = serde_json::from_str::<Value>(&self.tr_raw) else { return Ok(()) }; // ainda está sendo gravado
        if v["run"].as_str().is_some_and(|r| !r.is_empty() && *r != *self.run.file_name().unwrap_or_default().to_string_lossy()) { return Ok(()); } // é de outro processo
        self.what.transform = Transform::from(&v);
        for w in &self.wins { if let Some(p) = &w.player { p.transform(self.what.transform); } if let Some(b) = &w.browser { b.transform(&self.tr_raw); } }
        Ok(())
    }
    fn cleanup(&mut self, redraw: bool) { self.wins.clear_all(); if redraw { desktop::refresh(); } }
}
trait ClearAll { fn clear_all(&mut self); }
impl ClearAll for Vec<Win> { fn clear_all(&mut self) { for mut w in self.drain(..) { w.player = None; w.browser = None; unsafe { let _ = DestroyWindow(w.h); } } } }
