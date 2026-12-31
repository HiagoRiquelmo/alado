//! Abertura do app: argumentos, pastas, instância única, cópia dos dados do Alado original e as duas threads.
use super::{core::{self, Env, Tx, OWN_NAME, RELAUNCH}, effects::sha1_hex, ram_support::RamSupport, webview_setup, window::{self, Options}};
use crate::{base::{i18n::I18n, log, migrations::{self, Dirs}, store::Store, winsys}, smbus::{helper, pawnio, protocol::parse_helper_args}};
use std::{os::windows::process::CommandExt, path::{Path, PathBuf}, rc::Rc, sync::{atomic::Ordering, mpsc::channel, Arc, Mutex}, time::Instant};
use windows::{core::HSTRING, Win32::{Foundation::{CloseHandle, GetLastError, ERROR_ALREADY_EXISTS}, System::Threading::CreateMutexW}};

/// Pasta com a interface, os efeitos e os plugins: "ui" ao lado do programa ou, no desenvolvimento, ALADO_UI.
fn root(exe: &Path) -> (PathBuf, bool) {
    let own = exe.with_file_name("ui");
    if own.join("src").join("renderer").exists() { return (own, true); }
    (std::env::var_os("ALADO_UI").map(PathBuf::from).unwrap_or(own), false)
}
pub fn run() -> i32 {
    let started = Instant::now();
    let args: Vec<String> = std::env::args_os().skip(1).map(|a| a.to_string_lossy().into_owned()).collect();
    let has = |f: &str| args.iter().any(|a| a == f);
    let exe = std::env::current_exe().unwrap_or_default();
    let app_data = std::env::var_os("APPDATA").map(PathBuf::from).unwrap_or_default();
    let (root, installed) = root(&exe);
    let locales = root.join("src").join("locales");
    if let Some(h) = parse_helper_args(&args, &app_data.join(OWN_NAME)) {
        return helper::run(helper::Options { data_dir: h.data_dir, exe, task_args: h.task_args, register: h.register, install_driver: h.install_driver, locales }, Rc::new(pawnio::Real::new()), None);
    }
    if let Some(c) = args.iter().find_map(|a| a.strip_prefix("--alado-wallpaper=")) { return crate::wallpaper::run::run(&root, c); }
    // --profile=<pasta>: só para testes: dados e "Documentos" isolados
    let profile = args.iter().find_map(|a| a.strip_prefix("--profile=")).filter(|p| !p.is_empty()).map(PathBuf::from);
    let (data, documents) = match &profile { Some(p) => (p.join("data"), p.join("docs")), None => (app_data.join(OWN_NAME), window::documents()) };
    // chamado pelo instalador: baixa a WebView2 da Microsoft se ela faltar neste PC
    if has("--setup-webview2") { return i32::from(!webview_setup::ensure(false)); }
    // a versão portátil roda de uma pasta temporária que some ao fechar: o Windows e o reinício abrem o .exe original
    let portable = std::env::var_os("PORTABLE_EXECUTABLE_FILE").filter(|p| !p.is_empty()).map(PathBuf::from);
    // a cópia da pasta de montagem não é a instalação de verdade: nunca se registra para abrir com o Windows
    let build = exe.to_string_lossy().to_lowercase().contains("\\win-unpacked\\");
    let env = Env { root, data, documents, exe, portable, hidden: has("--hidden"), no_hw: has("--no-hardware"), dev: profile.is_some(), installed: installed && profile.is_none() && !build };
    let support = |e: &Env| RamSupport::new(Box::new(core::Real), I18n::new(&locales, winsys::saved_language(&e.data)), e.exe.clone(), e.data.clone(), e.root.join("build"), Box::new(|_| {}));
    // chamado pelo desinstalador: desfaz o que o app registrou no Windows e sai
    if has("--uninstall") {
        if winsys::run_entry(OWN_NAME).is_some_and(|c| c.to_lowercase().contains(&env.exe.to_string_lossy().to_lowercase())) { winsys::set_run_entry(OWN_NAME, None); }
        support(&env).remove_task();
        return 0;
    }
    let _ = std::fs::create_dir_all(&env.data);
    // chamado pelo instalador: deixa o RGB das memórias pronto (driver e módulos que vêm com o app, uma permissão só) e sai
    if has("--setup-ram") {
        log::start(&env.data);
        let r = support(&env).preinstall(&env.root.join("build").join("pawnio"));
        let s = Store::open(&env.data);
        if r.is_ok() { s.set("ram.enabled", Some(true.into())); }
        let _ = s.save_now();
        match r { Ok(()) => crate::log!("instalador: RGB das memórias ativado"), Err(e) => crate::log!("instalador: RGB das memórias não ativado: {e}") }
        return 0;
    }
    // uma instância por pasta de dados: a segunda só mostra a janela da primeira
    let class = format!("Alado_{}", &sha1_hex(env.data.to_string_lossy().to_lowercase().as_bytes())[..12]);
    let lock = unsafe { let m = CreateMutexW(None, false, &HSTRING::from(&class)); if GetLastError() == ERROR_ALREADY_EXISTS { window::show_other(&class); return 0; } m };
    log::start(&env.data);
    std::panic::set_hook(Box::new(|i| crate::error!("Falha interna: {i}")));
    crate::log!("=== Alado {} iniciando ({}) — {}", crate::VERSION, if env.hidden { "com o Windows" } else { "aberto pela pessoa" }, env.exe.display());
    if !env.dev { migrations::from_original(&Dirs { documents: &env.documents, app_data: &app_data, data: &env.data }, OWN_NAME); }
    if !webview_setup::ensure(true) { return 1; }
    let store = Store::open(&env.data);
    let (tx, rx) = channel();
    let (tx, engine) = (Tx(tx), Arc::new(Mutex::new(None)));
    let opt = Options {
        index: env.root.join("src").join("renderer").join("index.html"), icon: env.root.join("build").join("icon.ico"), user_data: env.data.join("WebView2"), class,
        hidden: env.hidden, gpu: store.flag("app.gpu"), follow_theme: store.flag("ui.themeFollow"), debug_port: std::env::var("ALADO_DEPURAR").ok().filter(|_| env.dev),
    };
    let ui = match window::create(opt, tx.clone(), engine.clone()) { Ok(u) => u, Err(e) => { crate::error!("Janela: {e}"); return 1; } };
    let (e2, exe) = (env.clone(), env.portable.clone().unwrap_or(env.exe.clone()));
    let main = std::thread::Builder::new().name("Alado principal".into()).stack_size(8 << 20).spawn(move || core::serve(e2, store, ui, tx, &rx, engine, started));
    window::serve();
    if let Ok(m) = main { let _ = m.join(); }
    if RELAUNCH.load(Ordering::Relaxed) {
        if let Ok(m) = lock { unsafe { let _ = CloseHandle(m); } } // a nova abertura precisa do lugar livre
        let _ = std::process::Command::new(exe).args(&args).creation_flags(0x0000_0008).spawn();
    }
    0
}
