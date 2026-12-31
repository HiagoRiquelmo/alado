//! A janela do app: WebView2 com a interface original, bandeja, atalhos globais, diálogos e avisos do Windows.
//! Tudo aqui roda na thread da janela; a principal (core.rs) manda tarefas por `Ui`.
use super::core::{App, Tx};
use crate::{base::{files, process}, capture::{screen::Shot, sound::Block}, engine::{plugin::host::{Frame, Grid}, Engine}};
use serde_json::{json, Value};
use std::{cell::{Cell, RefCell}, collections::VecDeque, path::{Path, PathBuf}, rc::Rc, sync::{mpsc::sync_channel, Arc, Mutex}, time::{Duration, Instant}};
use webview2_com::{Microsoft::Web::WebView2::Win32::*, *};
use windows::{core::{Result, *}, Win32::{Foundation::*, Graphics::{Dwm::*, Gdi::*}, System::{Com::*, LibraryLoader::*, Power::*, RemoteDesktop::*}, UI::{Accessibility::*, HiDpi::*, Input::KeyboardAndMouse::*, Shell::{Common::COMDLG_FILTERSPEC, *}, WindowsAndMessaging::*}}};

const BACKGROUND: u32 = 0x001a_0f0b; // #0b0f1a
const WM_JOB: u32 = WM_APP + 1;
const WM_TRAY: u32 = WM_APP + 2;
pub const WM_SHOW: u32 = WM_APP + 3; // outra abertura do app pediu esta janela
const T_COVER: usize = 1;
const T_HIDDEN: usize = 2;
const T_TRIM: usize = 3;
const BRIDGE: &str = include_str!("bridge.js");

/// O que um item da bandeja faz.
#[derive(Clone, PartialEq, Debug)]
pub enum Act { Open, Quit, Ui(String) }
#[derive(Clone, PartialEq, Debug)]
pub enum MenuItem { Line, Item { label: String, enabled: bool, act: Act }, Radio { label: String, enabled: bool, items: Vec<(String, bool, Act)> } }
pub struct Filter { pub name: String, pub exts: Vec<String> }
pub enum Pick { Files { many: bool, filter: Filter }, Folder }

/// Memória compartilhada com a página para a Ambientação: `SCREENS` imagens e, depois, `SOUNDS` blocos de som, em rodízio.
struct Pipe { buf: ICoreWebView2SharedBuffer, at: *mut u8, shot: usize, sound: usize }
impl Drop for Pipe { fn drop(&mut self) { unsafe { let _ = self.buf.Close(); } } }
const SCREENS: usize = 3;
const SCREEN_BYTES: usize = 256 * 1024;
const SOUNDS: usize = 64;
const SOUND_FRAMES: usize = 1024;
const PIPE_BYTES: usize = SCREENS * SCREEN_BYTES + SOUNDS * SOUND_FRAMES * 8;

type Task = Box<dyn FnOnce(&Rc<Window>) + Send>;
struct Shared { queue: Mutex<VecDeque<Task>>, hwnd: isize }
/// Lado da principal: manda mensagens à página e tarefas à thread da janela.
#[derive(Clone)]
pub struct Ui(Arc<Shared>);
impl Ui {
    pub fn run(&self, f: impl FnOnce(&Rc<Window>) + Send + 'static) {
        self.0.queue.lock().unwrap_or_else(|e| e.into_inner()).push_back(Box::new(f));
        unsafe { let _ = PostMessageW(Some(HWND(self.0.hwnd as _)), WM_JOB, WPARAM(0), LPARAM(0)); }
    }
    /// Espera a resposta da thread da janela (no máximo 3 s).
    pub fn call<T: Send + 'static>(&self, f: impl FnOnce(&Rc<Window>) -> T + Send + 'static) -> Option<T> {
        let (tx, rx) = sync_channel(1);
        self.run(move |w| { let _ = tx.send(f(w)); });
        rx.recv_timeout(Duration::from_secs(3)).ok()
    }
    fn post(&self, v: &Value) { let s = HSTRING::from(v.to_string()); self.run(move |w| if let Some(v) = &*w.web.borrow() { unsafe { let _ = v.PostWebMessageAsString(&s); } }); }
    /// Mensagem para a página (o `webContents.send` do original).
    pub fn emit(&self, channel: &str, payload: Value) { self.post(&json!({ "c": channel, "a": payload })); }
    pub fn reply(&self, id: u64, r: std::result::Result<Value, String>) { if id != 0 { self.post(&match r { Ok(v) => json!({ "i": id, "v": v }), Err(e) => json!({ "i": id, "e": e }) }); } }
    /// Diálogo do Windows para escolher arquivos ou uma pasta; `done` recebe None se a pessoa cancelar.
    pub fn pick(&self, tx: &Tx, title: String, pick: Pick, done: impl FnOnce(&mut App, Option<Vec<String>>) + Send + 'static) {
        let tx = tx.clone();
        self.run(move |w| { let r = unsafe { w.dialog(&title, &pick) }.ok().filter(|v| !v.is_empty()); tx.run(move |a| done(a, r)); });
    }
}

pub struct Options { pub index: PathBuf, pub icon: PathBuf, pub user_data: PathBuf, pub class: String, pub hidden: bool, pub gpu: bool, pub follow_theme: bool, pub debug_port: Option<String> }
pub struct Window {
    pub hwnd: HWND, pub tx: Tx, engine: Arc<Mutex<Option<Engine>>>, shared: Arc<Shared>, opt: Options, url: String,
    ctrl: RefCell<Option<ICoreWebView2Controller>>, web: RefCell<Option<ICoreWebView2>>, env: RefCell<Option<ICoreWebView2Environment>>,
    menu: RefCell<Vec<MenuItem>>, tray: Cell<bool>, icon: Cell<HICON>, taskbar: u32, hotkeys: RefCell<Vec<(i32, String)>>, hook: Cell<HWINEVENTHOOK>,
    pipe: RefCell<Option<Pipe>>, shot: RefCell<Option<Shot>>,
    covered: Cell<bool>, visible: Cell<bool>, minimized: Cell<bool>, loaded: Cell<bool>, follow: Cell<bool>, zoom: Cell<f64>, full: Cell<Option<WINDOWPLACEMENT>>, failed_at: Cell<Option<Instant>>,
}
thread_local! { static WINDOW: RefCell<Option<Rc<Window>>> = const { RefCell::new(None) }; }
fn current() -> Option<Rc<Window>> { WINDOW.with(|w| w.borrow().clone()) }

/// Janela do tamanho pedido (em pixels lógicos) no centro da área livre do monitor principal; maior que ela, encolhe.
fn placement(scale: f64) -> (i32, i32, i32, i32) {
    let mut r = RECT::default();
    unsafe { let _ = SystemParametersInfoW(SPI_GETWORKAREA, 0, Some((&raw mut r).cast()), Default::default()); }
    let (aw, ah) = (r.right - r.left, r.bottom - r.top);
    let (w, h) = (((1440.0 * scale) as i32).min(aw), ((900.0 * scale) as i32).min(ah));
    (r.left + (aw - w) / 2, r.top + (ah - h) / 2, w, h)
}
/// Menus do Windows no tema escuro, como os do app original. As funções não têm nome público; sem elas, ficam claros.
fn menu_theme(follow: bool) {
    unsafe {
        let Ok(m) = LoadLibraryW(w!("uxtheme.dll")) else { return };
        if let Some(f) = GetProcAddress(m, PCSTR(135 as _)) { std::mem::transmute::<_, extern "system" fn(i32) -> i32>(f)(if follow { 1 } else { 2 }); }
        if let Some(f) = GetProcAddress(m, PCSTR(136 as _)) { std::mem::transmute::<_, extern "system" fn()>(f)(); }
    }
}
fn system_dark() -> bool {
    use windows::Win32::System::Registry::*;
    let (mut v, mut n) = (1u32, 4u32);
    unsafe { let _ = RegGetValueW(HKEY_CURRENT_USER, w!("Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize"), w!("AppsUseLightTheme"), RRF_RT_REG_DWORD, None, Some((&raw mut v).cast()), Some(&mut n)); }
    v == 0
}

/// Cria a janela (ainda sem a página).
pub fn create(opt: Options, tx: Tx, engine: Arc<Mutex<Option<Engine>>>) -> Result<Ui> {
    unsafe {
        let _ = SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
        CoInitializeEx(None, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE).ok()?;
        menu_theme(opt.follow_theme);
        let inst: HINSTANCE = GetModuleHandleW(None)?.into();
        let class = HSTRING::from(&opt.class);
        let file = HSTRING::from(opt.icon.as_path());
        let load = |i: SYSTEM_METRICS_INDEX| LoadImageW(None, &file, IMAGE_ICON, GetSystemMetrics(i), GetSystemMetrics(i), LR_LOADFROMFILE).map(|h| HICON(h.0)).unwrap_or_default();
        let (big, small) = (load(SM_CXICON), load(SM_CXSMICON));
        RegisterClassExW(&WNDCLASSEXW { cbSize: size_of::<WNDCLASSEXW>() as u32, lpfnWndProc: Some(proc), hInstance: inst, lpszClassName: PCWSTR(class.as_ptr()), hCursor: LoadCursorW(None, IDC_ARROW)?, hIcon: big, hIconSm: small, hbrBackground: CreateSolidBrush(COLORREF(BACKGROUND)), ..Default::default() });
        let (x, y, w, h) = placement(f64::from(GetDpiForSystem()) / 96.0);
        let hwnd = CreateWindowExW(WINDOW_EX_STYLE(0), &class, w!("Alado"), WS_OVERLAPPEDWINDOW, x, y, w, h, None, None, Some(inst), None)?;
        let shared = Arc::new(Shared { queue: Mutex::default(), hwnd: hwnd.0 as isize });
        let win = Rc::new(Window {
            hwnd, tx, engine, shared: shared.clone(), url: files::file_url(&opt.index), follow: Cell::new(opt.follow_theme), opt, ctrl: RefCell::default(), web: RefCell::default(), env: RefCell::default(), menu: RefCell::default(), tray: Cell::new(false),
            icon: Cell::new(small), taskbar: RegisterWindowMessageW(w!("TaskbarCreated")), hotkeys: RefCell::default(), hook: Cell::new(HWINEVENTHOOK::default()), covered: Cell::new(false), visible: Cell::new(false), minimized: Cell::new(false),
            pipe: RefCell::default(), shot: RefCell::default(), loaded: Cell::new(false), zoom: Cell::new(0.0), full: Cell::new(None), failed_at: Cell::new(None),
        });
        WINDOW.with(|c| *c.borrow_mut() = Some(win.clone()));
        win.frame_theme();
        let _ = WTSRegisterSessionNotification(hwnd, NOTIFY_FOR_THIS_SESSION);
        let _ = RegisterSuspendResumeNotification(HANDLE(hwnd.0), DEVICE_NOTIFY_WINDOW_HANDLE);
        if !win.opt.hidden { let _ = ShowWindow(hwnd, SW_SHOW); let _ = SetForegroundWindow(hwnd); }
        Ok(Ui(shared))
    }
}
/// Abre a página e atende a janela até o app sair.
pub fn serve() {
    let Some(w) = current() else { return };
    unsafe {
        if let Err(e) = w.open_page() {
            crate::error!("WebView2: {e}");
            MessageBoxW(None, &HSTRING::from(format!("Não foi possível abrir a interface do Alado (WebView2): {e}")), w!("Alado"), MB_OK | MB_ICONERROR);
            w.tx.run(|a| a.quit(false));
        }
        drop(w);
        let mut m = MSG::default();
        while GetMessageW(&mut m, None, 0, 0).as_bool() { let _ = TranslateMessage(&m); DispatchMessageW(&m); }
    }
}
fn take(p: PWSTR) -> String { unsafe { let s = if p.is_null() { String::new() } else { p.to_string().unwrap_or_default() }; CoTaskMemFree(Some(p.0 as _)); s } }

impl Window {
    unsafe fn open_page(self: &Rc<Self>) -> std::result::Result<(), webview2_com::Error> {
        let opts = CoreWebView2EnvironmentOptions::default();
        let mut args = String::from("--allow-file-access-from-files --disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows --autoplay-policy=no-user-gesture-required");
        if !self.opt.gpu { args.push_str(" --disable-gpu"); } // os efeitos 2D não precisam da placa; religável em Ajustes
        if let Some(p) = &self.opt.debug_port { args.push_str(&format!(" --remote-debugging-port={p}")); }
        opts.set_additional_browser_arguments(args);
        let (data, slot) = (HSTRING::from(self.opt.user_data.as_path()), Rc::new(RefCell::new(None)));
        let s = slot.clone();
        CreateCoreWebView2EnvironmentCompletedHandler::wait_for_async_operation(
            Box::new(move |h| { let o: ICoreWebView2EnvironmentOptions = opts.into(); CreateCoreWebView2EnvironmentWithOptions(PCWSTR::null(), &data, &o, &h).map_err(webview2_com::Error::WindowsError) }),
            Box::new(move |e, env| { e?; *s.borrow_mut() = env; Ok(()) }))?;
        let env: ICoreWebView2Environment = slot.take().ok_or_else(|| windows::core::Error::from(E_FAIL))?;
        let (hwnd, slot, e2) = (self.hwnd, Rc::new(RefCell::new(None)), env.clone());
        let s = slot.clone();
        CreateCoreWebView2ControllerCompletedHandler::wait_for_async_operation(
            Box::new(move |h| e2.CreateCoreWebView2Controller(hwnd, &h).map_err(webview2_com::Error::WindowsError)),
            Box::new(move |e, c| { e?; *s.borrow_mut() = c; Ok(()) }))?;
        let ctrl: ICoreWebView2Controller = slot.take().ok_or_else(|| windows::core::Error::from(E_FAIL))?;
        let web = ctrl.CoreWebView2()?;
        if let Ok(c) = ctrl.cast::<ICoreWebView2Controller2>() { c.SetDefaultBackgroundColor(COREWEBVIEW2_COLOR { A: 255, R: 0x0b, G: 0x0f, B: 0x1a })?; }
        let set = web.Settings()?;
        set.SetAreDefaultContextMenusEnabled(false)?;
        set.SetIsStatusBarEnabled(false)?;
        set.SetIsZoomControlEnabled(false)?;
        set.SetIsBuiltInErrorPageEnabled(false)?;
        if let Ok(s) = set.cast::<ICoreWebView2Settings3>() { s.SetAreBrowserAcceleratorKeysEnabled(false)?; }
        if let Ok(s) = set.cast::<ICoreWebView2Settings4>() { s.SetIsPasswordAutosaveEnabled(false)?; s.SetIsGeneralAutofillEnabled(false)?; }
        if let Ok(s) = set.cast::<ICoreWebView2Settings5>() { s.SetIsPinchZoomEnabled(false)?; }
        if let Ok(s) = set.cast::<ICoreWebView2Settings6>() { s.SetIsSwipeNavigationEnabled(false)?; }
        if let Ok(s) = set.cast::<ICoreWebView2Settings8>() { s.SetIsReputationCheckingRequired(false)?; }
        *self.env.borrow_mut() = Some(env);
        *self.web.borrow_mut() = Some(web.clone());
        *self.ctrl.borrow_mut() = Some(ctrl.clone());
        self.page_theme();
        self.resize();
        ctrl.SetIsVisible(true)?;
        self.listen(&web, &ctrl)?;
        let v = web.clone();
        AddScriptToExecuteOnDocumentCreatedCompletedHandler::wait_for_async_operation(Box::new(move |h| v.AddScriptToExecuteOnDocumentCreated(&HSTRING::from(BRIDGE), &h).map_err(webview2_com::Error::WindowsError)), Box::new(|e, _| { e?; Ok(()) }))?;
        web.Navigate(&HSTRING::from(&self.url))?;
        if GetForegroundWindow() == self.hwnd { let _ = ctrl.MoveFocus(COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC); }
        Ok(())
    }
    unsafe fn listen(&self, web: &ICoreWebView2, ctrl: &ICoreWebView2Controller) -> Result<()> {
        let mut t = 0i64;
        web.add_WebMessageReceived(&WebMessageReceivedEventHandler::create(Box::new(|_, a| { if let (Some(w), Some(a)) = (current(), a) { w.message(&a)?; } Ok(()) })), &mut t)?;
        web.add_NavigationStarting(&NavigationStartingEventHandler::create(Box::new(|_, a| {
            let (Some(w), Some(a)) = (current(), a) else { return Ok(()) };
            let mut u = PWSTR::null();
            a.Uri(&mut u)?;
            if take(u).split('#').next() != Some(&w.url) { a.SetCancel(true)?; } else { w.pipe.take(); w.tx.run(|a| a.page_loading()); }
            Ok(())
        })), &mut t)?;
        web.add_NavigationCompleted(&NavigationCompletedEventHandler::create(Box::new(|_, _| {
            if let Some(w) = current() { if !w.loaded.replace(true) { w.tx.run(|a| a.page_ready()); if w.opt.hidden && !w.visible.get() { w.on_hidden(); } } }
            Ok(())
        })), &mut t)?;
        web.add_NewWindowRequested(&NewWindowRequestedEventHandler::create(Box::new(|_, a| {
            if let Some(a) = a { a.SetHandled(true)?; let mut u = PWSTR::null(); a.Uri(&mut u)?; let u = take(u); if u.starts_with("http:") || u.starts_with("https:") { process::open(&u); } }
            Ok(())
        })), &mut t)?;
        web.add_PermissionRequested(&PermissionRequestedEventHandler::create(Box::new(|_, a| {
            if let Some(a) = a { let mut u = PWSTR::null(); a.Uri(&mut u)?; if take(u).starts_with("file:") { a.SetState(COREWEBVIEW2_PERMISSION_STATE_ALLOW)?; } }
            Ok(())
        })), &mut t)?;
        web.add_ProcessFailed(&ProcessFailedEventHandler::create(Box::new(|_, a| {
            let (Some(w), Some(a)) = (current(), a) else { return Ok(()) };
            let mut k = COREWEBVIEW2_PROCESS_FAILED_KIND::default();
            a.ProcessFailedKind(&mut k)?;
            crate::error!("WebView2: um processo parou (tipo {})", k.0);
            // a iluminação roda na página: sem ela os LEDs congelam. No máximo uma vez a cada 10 s, para não virar laço
            let again = w.failed_at.get().is_none_or(|t| t.elapsed() > Duration::from_secs(10));
            if again && (k == COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED || k == COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED) {
                w.failed_at.set(Some(Instant::now()));
                let browser = k == COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED;
                Ui(w.shared.clone()).run(move |w| if browser {
                    w.pipe.take(); w.web.take(); w.ctrl.take(); w.env.take();
                    if let Err(e) = w.open_page() { crate::error!("WebView2: {e}"); }
                } else if let Some(v) = &*w.web.borrow() { let _ = v.Reload(); });
            }
            Ok(())
        })), &mut t)?;
        // atalhos de teclado do menu padrão do app original
        ctrl.add_AcceleratorKeyPressed(&AcceleratorKeyPressedEventHandler::create(Box::new(|_, a| {
            let (Some(w), Some(a)) = (current(), a) else { return Ok(()) };
            let (mut kind, mut vk) = (COREWEBVIEW2_KEY_EVENT_KIND::default(), 0u32);
            a.KeyEventKind(&mut kind)?; a.VirtualKey(&mut vk)?;
            if kind == COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN && w.key(VIRTUAL_KEY(vk as u16)) { a.SetHandled(true)?; }
            Ok(())
        })), &mut t)
    }
    /// true se a tecla é um dos atalhos da janela.
    fn key(self: &Rc<Self>, vk: VIRTUAL_KEY) -> bool {
        let down = |k: VIRTUAL_KEY| unsafe { GetKeyState(i32::from(k.0)) } < 0;
        let (ctrl, shift, alt) = (down(VK_CONTROL), down(VK_SHIFT), down(VK_MENU));
        let ui = Ui(self.shared.clone());
        if vk == VK_F11 && !ctrl && !alt && !shift { ui.run(|w| w.full_screen()); return true; }
        if !ctrl || alt { return false; }
        match (vk, shift) {
            (VK_R, _) => ui.run(|w| if let Some(v) = &*w.web.borrow() { unsafe { let _ = v.Reload(); } }),
            (VK_I, true) => ui.run(|w| if let Some(v) = &*w.web.borrow() { unsafe { let _ = v.OpenDevToolsWindow(); } }),
            (VK_W, false) => unsafe { let _ = PostMessageW(Some(self.hwnd), WM_CLOSE, WPARAM(0), LPARAM(0)); },
            (VK_M, false) => ui.run(|w| unsafe { let _ = ShowWindow(w.hwnd, SW_MINIMIZE); }),
            (VK_0 | VK_NUMPAD0, false) => self.set_zoom(0.0),
            (VK_OEM_PLUS | VK_ADD, _) => self.set_zoom(self.zoom.get() + 0.5),
            (VK_OEM_MINUS | VK_SUBTRACT, false) => self.set_zoom(self.zoom.get() - 0.5),
            _ => return false,
        }
        true
    }
    fn set_zoom(&self, z: f64) { self.zoom.set(z); if let Some(c) = &*self.ctrl.borrow() { unsafe { let _ = c.SetZoomFactor(1.2f64.powf(z)); } } }
    fn full_screen(&self) {
        unsafe {
            let style = GetWindowLongPtrW(self.hwnd, GWL_STYLE);
            let frame = WS_OVERLAPPEDWINDOW.0 as isize;
            if let Some(p) = self.full.take() {
                SetWindowLongPtrW(self.hwnd, GWL_STYLE, style | frame);
                let _ = SetWindowPlacement(self.hwnd, &p);
                let _ = SetWindowPos(self.hwnd, None, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_FRAMECHANGED);
            } else {
                let mut p = WINDOWPLACEMENT { length: size_of::<WINDOWPLACEMENT>() as u32, ..Default::default() };
                let mut m = MONITORINFO { cbSize: size_of::<MONITORINFO>() as u32, ..Default::default() };
                if GetWindowPlacement(self.hwnd, &mut p).is_err() || !GetMonitorInfoW(MonitorFromWindow(self.hwnd, MONITOR_DEFAULTTONEAREST), &mut m).as_bool() { return; }
                self.full.set(Some(p));
                SetWindowLongPtrW(self.hwnd, GWL_STYLE, style & !frame);
                let r = m.rcMonitor;
                let _ = SetWindowPos(self.hwnd, Some(HWND_TOP), r.left, r.top, r.right - r.left, r.bottom - r.top, SWP_FRAMECHANGED);
            }
        }
    }
    unsafe fn message(&self, a: &ICoreWebView2WebMessageReceivedEventArgs) -> Result<()> {
        let mut u = PWSTR::null();
        a.Source(&mut u)?;
        if take(u).split('#').next() != Some(&self.url) { return Ok(()); }
        let mut s = PWSTR::null();
        a.TryGetWebMessageAsString(&mut s)?;
        // quadro de cores: direto para o motor
        if let Some(f) = frames(s.as_wide()) {
            CoTaskMemFree(Some(s.0 as _));
            if let Some(e) = &*self.engine.lock().unwrap_or_else(|e| e.into_inner()) { e.frames(f); }
            return Ok(());
        }
        let Ok(Value::Array(mut m)) = serde_json::from_str::<Value>(&take(s)) else { return Ok(()) };
        if m.len() != 3 { return Ok(()); }
        let (Value::Array(args), Value::String(ch), id) = (m.remove(2), m.remove(1), m[0].as_u64().unwrap_or(0)) else { return Ok(()) };
        if ch == "file" {
            let token = args.first().and_then(Value::as_str).unwrap_or("").to_string();
            let path = a.cast::<ICoreWebView2WebMessageReceivedEventArgs2>().and_then(|a| a.AdditionalObjects()).and_then(|o| o.GetValueAtIndex(0)).and_then(|o| o.cast::<ICoreWebView2File>()).and_then(|f| { let mut p = PWSTR::null(); f.Path(&mut p)?; Ok(take(p)) }).unwrap_or_default();
            self.tx.run(move |a| a.dropped(token, path));
        } else if ch == "pipe" {
            if let Err(e) = self.open_pipe() { crate::error!("Ambientação: memória compartilhada: {e}"); }
        } else { self.tx.run(move |a| a.handle(id, &ch, args)); }
        Ok(())
    }
    /// A página pediu a memória da Ambientação (uma vez por carregamento).
    unsafe fn open_pipe(&self) -> Result<()> {
        let env: ICoreWebView2Environment12 = self.env.borrow().as_ref().ok_or(E_FAIL)?.cast()?;
        let web: ICoreWebView2_17 = self.web.borrow().as_ref().ok_or(E_FAIL)?.cast()?;
        let buf = env.CreateSharedBuffer(PIPE_BYTES as u64)?;
        let mut at = std::ptr::null_mut();
        buf.Buffer(&mut at)?;
        web.PostSharedBufferToScript(&buf, COREWEBVIEW2_SHARED_BUFFER_ACCESS_READ_ONLY, PCWSTR::null())?;
        *self.pipe.borrow_mut() = Some(Pipe { buf, at, shot: 0, sound: 0 });
        self.send_shot(); // tela parada: não viria outro
        Ok(())
    }
    fn send_media(&self, text: String) { if let Some(v) = &*self.web.borrow() { unsafe { let _ = v.PostWebMessageAsString(&HSTRING::from(text)); } } }
    fn send_shot(&self) {
        let (mut p, s) = (self.pipe.borrow_mut(), self.shot.borrow());
        let (Some(p), Some(s)) = (&mut *p, &*s) else { return };
        if s.data.len() > SCREEN_BYTES { return; }
        let at = p.shot * SCREEN_BYTES;
        p.shot = (p.shot + 1) % SCREENS;
        unsafe { std::ptr::copy_nonoverlapping(s.data.as_ptr(), p.at.add(at), s.data.len()); }
        self.send_media(format!("s{at},{},{}", s.w, s.h));
    }
    /// Imagem nova da tela; None esquece a última (captura desligada).
    pub fn screen(&self, s: Option<Shot>) { let new = s.is_some(); *self.shot.borrow_mut() = s; if new { self.send_shot(); } }
    pub fn sound(&self, b: &Block) {
        let mut p = self.pipe.borrow_mut();
        let Some(p) = &mut *p else { return };
        for c in b.data.chunks(SOUND_FRAMES * 2) {
            let at = SCREENS * SCREEN_BYTES + p.sound * SOUND_FRAMES * 8;
            p.sound = (p.sound + 1) % SOUNDS;
            unsafe { std::ptr::copy_nonoverlapping(c.as_ptr().cast::<u8>(), p.at.add(at), c.len() * 4); }
            self.send_media(format!("a{at},{},{}", c.len() / 2, b.rate));
        }
    }
    /// Tira a janela da captura enquanto ela roda: sem isso a prévia mostraria a própria janela dentro dela (efeito túnel)
    /// e os LEDs pegariam o fundo do app em vez do que está atrás dele.
    pub fn exclude_from_capture(&self, on: bool) { unsafe { if let Err(e) = SetWindowDisplayAffinity(self.hwnd, if on { WDA_EXCLUDEFROMCAPTURE } else { WDA_NONE }) { crate::warn!("Captura de tela: não deu para {} a janela da captura: {e}", if on { "tirar" } else { "devolver" }); } } }
    fn resize(&self) { if let Some(c) = &*self.ctrl.borrow() { unsafe { let mut r = RECT::default(); if GetClientRect(self.hwnd, &mut r).is_ok() && r.right > 0 { let _ = c.SetBounds(r); } } } }
    pub fn set_follow_theme(&self, follow: bool) { self.follow.set(follow); menu_theme(follow); self.frame_theme(); self.page_theme(); }
    fn frame_theme(&self) { let dark: BOOL = (!self.follow.get() || system_dark()).into(); unsafe { let _ = DwmSetWindowAttribute(self.hwnd, DWMWA_USE_IMMERSIVE_DARK_MODE, (&raw const dark).cast(), 4); } }
    fn page_theme(&self) {
        let v = if self.follow.get() { COREWEBVIEW2_PREFERRED_COLOR_SCHEME_AUTO } else { COREWEBVIEW2_PREFERRED_COLOR_SCHEME_DARK };
        if let Some(w) = &*self.web.borrow() { unsafe { let _ = w.cast::<ICoreWebView2_13>().and_then(|w| w.Profile()).and_then(|p| p.SetPreferredColorScheme(v)); } }
    }

    pub fn show(&self) {
        unsafe {
            let _ = ShowWindow(self.hwnd, if IsIconic(self.hwnd).as_bool() { SW_RESTORE } else { SW_SHOW });
            let _ = SetForegroundWindow(self.hwnd);
        }
    }
    pub fn hide(&self) { unsafe { let _ = ShowWindow(self.hwnd, SW_HIDE); } }
    fn verse(&self) { Ui(self.shared.clone()).emit("window:verse", Value::Null); }
    fn timer(&self, id: usize, ms: u32) { unsafe { if ms == 0 { let _ = KillTimer(Some(self.hwnd), id); } else { SetTimer(Some(self.hwnd), id, ms, None); } } }
    // Escondida ou minimizada por um tempo: a interface desmonta a tela e a memória parada volta ao Windows. O efeito e os
    // dispositivos continuam.
    fn on_hidden(&self) { self.timer(T_TRIM, 0); self.timer(T_HIDDEN, 15000); }
    fn on_shown(&self) { self.timer(T_HIDDEN, 0); self.timer(T_TRIM, 0); Ui(self.shared.clone()).emit("window:background", false.into()); }
    /// Aberta, mas atrás de um jogo ou vídeo em tela cheia no mesmo monitor: vale o mesmo que escondida.
    fn check_cover(&self) {
        unsafe {
            let visible = IsWindowVisible(self.hwnd).as_bool() && !IsIconic(self.hwnd).as_bool();
            let focused = GetForegroundWindow() == self.hwnd;
            let now = visible && !focused && process::behind_fullscreen(self.hwnd);
            if !visible || focused { self.timer(T_COVER, 0); }
            if now == self.covered.replace(now) { return; }
            if now { self.on_hidden(); } else if visible { self.on_shown(); }
        }
    }
    /// Processos da WebView2: (pid, é o da página).
    pub fn processes(&self) -> Vec<(u32, bool)> {
        unsafe {
            let list = || -> Result<Vec<(u32, bool)>> {
                let c = self.env.borrow().as_ref().ok_or(E_FAIL)?.cast::<ICoreWebView2Environment8>()?.GetProcessInfos()?;
                let mut n = 0;
                c.Count(&mut n)?;
                (0..n).map(|i| { let p = c.GetValueAtIndex(i)?; let (mut id, mut k) = (0, COREWEBVIEW2_PROCESS_KIND::default()); p.ProcessId(&mut id)?; p.Kind(&mut k)?; Ok((id as u32, k == COREWEBVIEW2_PROCESS_KIND_RENDERER)) }).collect()
            };
            list().unwrap_or_default()
        }
    }
    fn trim_memory(&self) {
        let failed = self.processes().into_iter().map(|p| p.0).chain([std::process::id()]).filter(|p| !process::trim(*p)).count();
        if failed > 0 { crate::warn!("trimMemory: {failed} processo(s) não devolveram a memória"); }
    }

    unsafe fn tray_icon(&self, what: NOTIFY_ICON_MESSAGE) {
        let mut d = NOTIFYICONDATAW { cbSize: size_of::<NOTIFYICONDATAW>() as u32, hWnd: self.hwnd, uID: 1, uFlags: NIF_ICON | NIF_MESSAGE | NIF_TIP, uCallbackMessage: WM_TRAY, hIcon: self.icon.get(), ..Default::default() };
        for (a, b) in d.szTip.iter_mut().zip("Alado".encode_utf16()) { *a = b; }
        let _ = Shell_NotifyIconW(what, &d);
    }
    pub fn set_menu(&self, m: Vec<MenuItem>) { *self.menu.borrow_mut() = m; if !self.tray.replace(true) { unsafe { self.tray_icon(NIM_ADD); } } }
    pub fn menu(&self) -> Vec<MenuItem> { self.menu.borrow().clone() }
    unsafe fn pop_menu(&self) {
        let (items, mut acts) = (self.menu.borrow().clone(), vec![]);
        let Ok(menu) = CreatePopupMenu() else { return };
        let state = |on: bool| if on { MF_STRING } else { MF_STRING | MF_GRAYED };
        for i in &items {
            let _ = match i {
                MenuItem::Line => AppendMenuW(menu, MF_SEPARATOR, 0, None),
                MenuItem::Item { label, enabled, act } => { acts.push(act.clone()); AppendMenuW(menu, state(*enabled), acts.len(), &HSTRING::from(label)) }
                MenuItem::Radio { label, enabled, items } => CreatePopupMenu().and_then(|sub| {
                    let first = acts.len() + 1;
                    for (l, on, act) in items { acts.push(act.clone()); AppendMenuW(sub, MF_STRING, acts.len(), &HSTRING::from(l))?; if *on { CheckMenuRadioItem(sub, first as u32, acts.len() as u32, acts.len() as u32, MF_BYCOMMAND.0)?; } }
                    AppendMenuW(menu, state(*enabled) | MF_POPUP, sub.0 as usize, &HSTRING::from(label))
                }),
            };
        }
        let mut p = POINT::default();
        let _ = GetCursorPos(&mut p);
        let _ = SetForegroundWindow(self.hwnd); // sem isto o menu não fecha ao clicar fora
        let n = TrackPopupMenu(menu, TPM_RETURNCMD | TPM_RIGHTBUTTON, p.x, p.y, None, self.hwnd, None).0 as usize;
        let _ = PostMessageW(Some(self.hwnd), WM_NULL, WPARAM(0), LPARAM(0));
        let _ = DestroyMenu(menu);
        if let Some(a) = n.checked_sub(1).and_then(|i| acts.get(i)) { self.act(a.clone()); }
    }
    pub fn act(&self, a: Act) { match a { Act::Open => self.show(), Act::Quit => self.tx.run(|a| a.quit(false)), Act::Ui(s) => Ui(self.shared.clone()).emit("tray", s.into()) } }

    pub fn clear_hotkeys(&self) { for (id, _) in self.hotkeys.take() { unsafe { let _ = UnregisterHotKey(Some(self.hwnd), id); } } }
    /// Registra um atalho global: "ok", "busy" (outro programa já tem) ou "invalid".
    pub fn hotkey(&self, keys: &str, action: &str) -> &'static str {
        let Some((mods, vk)) = accelerator(keys) else { return "invalid" };
        let id = self.hotkeys.borrow().len() as i32 + 1;
        if unsafe { RegisterHotKey(Some(self.hwnd), id, mods, vk) }.is_err() { return "busy"; }
        self.hotkeys.borrow_mut().push((id, action.into()));
        "ok"
    }
    /// Liga ou desliga o aviso de troca da janela da frente (perfis por programa).
    pub fn watch_foreground(&self, on: bool) {
        unsafe extern "system" fn changed(_: HWINEVENTHOOK, _: u32, _: HWND, _: i32, _: i32, _: u32, _: u32) { if let Some(w) = current() { w.tx.run(|a| a.foreground_changed()); } }
        unsafe {
            if on == !self.hook.get().is_invalid() { return; }
            if on { self.hook.set(SetWinEventHook(EVENT_SYSTEM_FOREGROUND, EVENT_SYSTEM_FOREGROUND, None, Some(changed), 0, 0, WINEVENT_OUTOFCONTEXT | WINEVENT_SKIPOWNPROCESS)); } else { let _ = UnhookWinEvent(self.hook.replace(HWINEVENTHOOK::default())); }
        }
    }
    unsafe fn dialog(&self, title: &str, pick: &Pick) -> Result<Vec<String>> {
        let d: IFileOpenDialog = CoCreateInstance(&FileOpenDialog, None, CLSCTX_INPROC_SERVER)?;
        d.SetTitle(&HSTRING::from(title))?;
        let mut o = d.GetOptions()? | FOS_FORCEFILESYSTEM;
        match pick {
            Pick::Folder => o |= FOS_PICKFOLDERS,
            Pick::Files { many, filter } => {
                if *many { o |= FOS_ALLOWMULTISELECT; }
                let (n, s) = (HSTRING::from(&filter.name), HSTRING::from(filter.exts.iter().map(|e| format!("*.{e}")).collect::<Vec<_>>().join(";")));
                d.SetFileTypes(&[COMDLG_FILTERSPEC { pszName: PCWSTR(n.as_ptr()), pszSpec: PCWSTR(s.as_ptr()) }])?;
            }
        }
        d.SetOptions(o)?;
        d.Show(Some(self.hwnd))?;
        let r = d.GetResults()?;
        (0..r.GetCount()?).map(|i| Ok(take(r.GetItemAt(i)?.GetDisplayName(SIGDN_FILESYSPATH)?))).collect()
    }
    /// Fecha tudo o que é da janela; o programa termina em seguida.
    pub fn close(&self) {
        self.clear_hotkeys();
        self.watch_foreground(false);
        unsafe {
            if self.tray.replace(false) { self.tray_icon(NIM_DELETE); }
            self.pipe.take();
            self.web.take();
            if let Some(c) = self.ctrl.take() { let _ = c.Close(); }
            self.env.take();
            let _ = DestroyWindow(self.hwnd);
            PostQuitMessage(0);
        }
    }

    unsafe fn on_message(self: &Rc<Self>, m: u32, w: WPARAM, l: LPARAM) -> Option<LRESULT> {
        match m {
            WM_JOB => { loop { let j = self.shared.queue.lock().unwrap_or_else(|e| e.into_inner()).pop_front(); match j { Some(j) => j(self), None => break } } }
            WM_SIZE => {
                let min = w.0 == SIZE_MINIMIZED as usize;
                if !min { self.resize(); }
                if min != self.minimized.replace(min) { if min { self.on_hidden(); } else { self.on_shown(); self.verse(); } }
            }
            WM_SHOWWINDOW => { let on = w.0 != 0; if on != self.visible.replace(on) && l.0 == 0 { if on { self.on_shown(); self.verse(); } else { self.on_hidden(); } } return None; }
            WM_MOVE | WM_MOVING => { if let Some(c) = &*self.ctrl.borrow() { let _ = c.NotifyParentWindowPositionChanged(); } return None; }
            WM_ACTIVATE => {
                if w.0 & 0xffff != 0 { self.check_cover(); if w.0 >> 16 == 0 { if let Some(c) = &*self.ctrl.borrow() { let _ = c.MoveFocus(COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC); } } } else { self.timer(T_COVER, 1000); }
            }
            WM_ERASEBKGND if self.ctrl.borrow().is_some() => return Some(LRESULT(1)),
            WM_GETMINMAXINFO => { let k = f64::from(GetDpiForWindow(self.hwnd)) / 96.0; (*(l.0 as *mut MINMAXINFO)).ptMinTrackSize = POINT { x: (720.0 * k) as i32, y: (560.0 * k) as i32 }; }
            WM_DPICHANGED => { let r = &*(l.0 as *const RECT); let _ = SetWindowPos(self.hwnd, None, r.left, r.top, r.right - r.left, r.bottom - r.top, SWP_NOZORDER | SWP_NOACTIVATE); }
            WM_SETTINGCHANGE => { if self.follow.get() { self.frame_theme(); } return None; }
            WM_DISPLAYCHANGE => { self.tx.run(|a| a.displays_changed()); return None; }
            WM_TIMER => match w.0 {
                T_COVER => self.check_cover(),
                T_HIDDEN => { self.timer(T_HIDDEN, 0); Ui(self.shared.clone()).emit("window:background", true.into()); self.timer(T_TRIM, 4000); }
                T_TRIM => { self.timer(T_TRIM, 0); self.trim_memory(); }
                _ => return None,
            },
            WM_TRAY => match l.0 as u32 { WM_LBUTTONUP => self.show(), WM_RBUTTONUP => self.pop_menu(), _ => {} },
            WM_SHOW => self.show(),
            WM_HOTKEY => { let a = self.hotkeys.borrow().iter().find(|h| h.0 == w.0 as i32).map(|h| h.1.clone()); if let Some(a) = a { self.act(Act::Ui(a)); } }
            WM_DEVICECHANGE => { self.tx.run(|a| a.usb_changed()); return None; } // chega também com a janela escondida
            WM_POWERBROADCAST => match w.0 as u32 { PBT_APMSUSPEND => self.tx.run(|a| a.suspend()), PBT_APMRESUMEAUTOMATIC => self.tx.run(|a| a.resume()), _ => return None },
            WM_WTSSESSION_CHANGE => if w.0 as u32 == WTS_SESSION_UNLOCK { self.tx.run(|a| a.unlocked()); },
            WM_CLOSE => self.tx.run(|a| a.close_asked()),
            // Windows desligando ou saindo da conta: grava os ajustes e dá tempo aos plugins de deixarem o aparelho no modo "Ao fechar o app"
            WM_ENDSESSION => if w.0 != 0 { let (tx, rx) = sync_channel(1); self.tx.run(move |a| a.session_end(tx)); let _ = rx.recv_timeout(Duration::from_millis(3000)); },
            m if m == self.taskbar && self.tray.get() => self.tray_icon(NIM_ADD), // o Explorador reiniciou
            _ => return None,
        }
        Some(LRESULT(0))
    }
}
unsafe extern "system" fn proc(h: HWND, m: u32, w: WPARAM, l: LPARAM) -> LRESULT {
    unsafe {
        if let Some(r) = current().filter(|c| c.hwnd == h).and_then(|c| c.on_message(m, w, l)) { return r; }
        DefWindowProcW(h, m, w, l)
    }
}

/// Quadro de cores montado pela ponte (bridge.js).
pub fn frames(s: &[u16]) -> Option<Vec<(String, Frame)>> {
    let cut = s.iter().position(|c| *c == 1)?;
    let head: Value = serde_json::from_str(&String::from_utf16(&s[..cut]).ok()?).ok()?;
    let mut at = cut + 1;
    let mut take = |n: &Value| -> Option<Vec<u8>> { let e = at.checked_add(n.as_u64()? as usize)?; let v = s.get(at..e)?.iter().map(|c| *c as u8).collect(); at = e; Some(v) };
    let name = |v: &Value| v.as_str().map(String::from);
    let size = |v: &Value| v.as_u64().map(|v| v as u32);
    head.as_array()?.iter().map(|d| {
        let device = if d[1].is_array() { Some(Grid { w: size(&d[1][0])?, h: size(&d[1][1])?, data: take(&d[1][2])? }) } else { None };
        let subs = d[2].as_array()?.iter().map(|g| Some((name(&g[0])?, Grid { w: size(&g[1])?, h: size(&g[2])?, data: take(&g[3])? }))).collect::<Option<_>>()?;
        let channels = d[3].as_array()?.iter().map(|c| Some((name(&c[0])?, take(&c[1])?))).collect::<Option<_>>()?;
        Some((name(&d[0])?, Frame { device, subs, channels }))
    }).collect()
}
/// "Control+Alt+Right" → combinação do RegisterHotKey.
pub fn accelerator(s: &str) -> Option<(HOT_KEY_MODIFIERS, u32)> {
    let (mut mods, mut key) = (HOT_KEY_MODIFIERS(0), None);
    for p in s.split('+') {
        let p = p.trim().to_lowercase();
        let vk = match p.as_str() {
            "control" | "ctrl" | "commandorcontrol" | "cmdorctrl" => { mods |= MOD_CONTROL; continue; }
            "alt" | "option" => { mods |= MOD_ALT; continue; }
            "shift" => { mods |= MOD_SHIFT; continue; }
            "super" | "meta" => { mods |= MOD_WIN; continue; }
            "right" => VK_RIGHT.0, "left" => VK_LEFT.0, "up" => VK_UP.0, "down" => VK_DOWN.0, "space" => VK_SPACE.0, "pageup" => VK_PRIOR.0, "pagedown" => VK_NEXT.0, "home" => VK_HOME.0, "end" => VK_END.0,
            "insert" => VK_INSERT.0, "delete" => VK_DELETE.0, "enter" | "return" => VK_RETURN.0, "tab" => VK_TAB.0, "backspace" => VK_BACK.0, "escape" | "esc" => VK_ESCAPE.0,
            _ => match p.as_bytes() {
                [c] if c.is_ascii_alphanumeric() => u16::from(c.to_ascii_uppercase()),
                [b'n', b'u', b'm', d] if d.is_ascii_digit() => VK_NUMPAD0.0 + u16::from(d - b'0'),
                [b'f', ..] => p[1..].parse::<u16>().ok().filter(|n| (1..=24).contains(n) && !p[1..].starts_with(['+', '0']))? + VK_F1.0 - 1,
                _ => return None,
            },
        };
        if key.replace(vk).is_some() { return None; }
    }
    Some((mods, u32::from(key?)))
}
/// Outra cópia do app já aberta com os mesmos dados: pede a janela dela.
pub fn show_other(class: &str) -> bool {
    unsafe {
        for _ in 0..50 {
            if let Ok(h) = FindWindowW(&HSTRING::from(class), None) { let _ = AllowSetForegroundWindow(process::pid_of(h)); return PostMessageW(Some(h), WM_SHOW, WPARAM(0), LPARAM(0)).is_ok(); }
            std::thread::sleep(Duration::from_millis(100));
        }
        false
    }
}
pub fn documents() -> PathBuf { unsafe { SHGetKnownFolderPath(&FOLDERID_Documents, KF_FLAG_DEFAULT, None).map(|p| PathBuf::from(take(p))).unwrap_or_else(|_| Path::new(&std::env::var("USERPROFILE").unwrap_or_default()).join("Documents")) } }
