//! A WebView2 vem com o Windows 11 e com quase todo Windows 10. Onde ela falta, o instalador (ou o app portátil, na
//! abertura) baixa o instalador oficial da Microsoft e o roda.
use crate::base::{http, winsys};
use std::time::Duration;
use webview2_com::Microsoft::Web::WebView2::Win32::GetAvailableCoreWebView2BrowserVersionString;
use windows::{core::{w, HSTRING, PCWSTR, PWSTR}, Win32::{System::Com::CoTaskMemFree, UI::{HiDpi::*, WindowsAndMessaging::*}}};

const URL: &str = "https://go.microsoft.com/fwlink/p/?LinkId=2124703";
/// Versão instalada neste PC.
pub fn version() -> Option<String> {
    unsafe {
        let mut p = PWSTR::null();
        GetAvailableCoreWebView2BrowserVersionString(PCWSTR::null(), &mut p).ok()?;
        let s = if p.is_null() { None } else { p.to_string().ok() };
        CoTaskMemFree(Some(p.0 as _));
        s.filter(|s| !s.is_empty())
    }
}
fn install() -> Result<(), String> {
    let r = http::get(URL, None, 32 << 20, Duration::from_secs(120))?;
    if r.status != 200 { return Err(format!("HTTP {}", r.status)); }
    let f = std::env::temp_dir().join(format!("AladoWebView2Setup-{}.exe", std::process::id()));
    std::fs::write(&f, r.body).map_err(|e| e.to_string())?;
    let run = (|| {
        // só roda o que a Microsoft assinou
        let cmd = format!("$s = Get-AuthenticodeSignature -LiteralPath '{}'; if ($s.Status -eq 'Valid' -and $s.SignerCertificate.Subject -match 'O=Microsoft Corporation') {{ 'ok' }}", f.display().to_string().replace('\'', "''"));
        if winsys::run("powershell.exe", &["-NoProfile", "-NonInteractive", "-Command", &cmd], Duration::from_secs(60)).out != "ok" { return Err("assinatura da Microsoft não confirmada".to_string()); }
        let d = winsys::run(&f.to_string_lossy(), &["/silent", "/install"], Duration::from_secs(600));
        if version().is_some() { Ok(()) } else { Err(format!("código {:?}", d.code)) }
    })();
    let _ = std::fs::remove_file(&f);
    run
}
/// Garante a WebView2. `ask`: pergunta antes de baixar. Devolve se dá para abrir a janela.
pub fn ensure(ask: bool) -> bool {
    if version().is_some() { return true; }
    let say = |t: &str, style| unsafe { let _ = SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2); MessageBoxW(None, &HSTRING::from(t), w!("Alado"), style) };
    if ask && say("O Alado precisa do WebView2, um componente gratuito da Microsoft que não está neste PC.\n\nBaixar e instalar agora?", MB_YESNO | MB_ICONINFORMATION) != IDYES { return false; }
    match install() {
        Ok(()) => true,
        Err(e) => { say(&format!("Não foi possível instalar o WebView2 ({e}).\n\nBaixe em https://developer.microsoft.com/microsoft-edge/webview2 e abra o Alado de novo."), MB_OK | MB_ICONERROR); false }
    }
}
