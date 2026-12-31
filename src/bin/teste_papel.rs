//! Desenha fora da tela os casos de um JSON e manda os pixels BGRA pela saída padrão, para comparar com o original.
use alado::{base::transform::Transform, wallpaper::{gpu::{picture, Gpu}, image, video::Video}};
use serde_json::Value;
use std::{io::Write, path::Path};
/// O que está atrás dos ícones agora e a cor dos pontos em que a área de trabalho aparece (na memória, nada é salvo).
fn tela() {
    use windows::Win32::{Foundation::*, Graphics::Gdi::*, UI::{HiDpi::*, WindowsAndMessaging::*}};
    unsafe {
        let _ = SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
        let class = |h| { let mut b = [0u16; 64]; let n = GetClassNameW(h, &mut b); String::from_utf16_lossy(&b[..n as usize]) };
        let progman = FindWindowW(windows::core::w!("Progman"), None).unwrap();
        let (mut kids, mut c) = (vec![], GetWindow(progman, GW_CHILD).ok());
        while let Some(h) = c { let mut r = RECT::default(); let _ = GetWindowRect(h, &mut r); kids.push(serde_json::json!([class(h), alado::base::process::pid_of(h), [r.left, r.top, r.right, r.bottom], IsWindowVisible(h).as_bool()])); c = GetWindow(h, GW_HWNDNEXT).ok(); }
        let (w, h) = (GetSystemMetrics(SM_CXSCREEN), GetSystemMetrics(SM_CYSCREEN));
        let dc = GetDC(None);
        let (mem, bmp) = (CreateCompatibleDC(Some(dc)), CreateCompatibleBitmap(dc, w, h));
        let old = SelectObject(mem, bmp.into());
        let _ = BitBlt(mem, 0, 0, w, h, Some(dc), 0, 0, SRCCOPY);
        let (mut grid, mut seen) = (vec![], vec![]);
        let mut wins = vec![];
        alado::base::process::each_window(&mut |x| { if !IsWindowVisible(x).as_bool() || IsIconic(x).as_bool() { return true; } if class(x) == "Progman" { return false; } let mut k = 0u32; let _ = windows::Win32::Graphics::Dwm::DwmGetWindowAttribute(x, windows::Win32::Graphics::Dwm::DWMWA_CLOAKED, (&raw mut k).cast(), 4); let mut r = RECT::default(); let _ = GetWindowRect(x, &mut r); if k == 0 { wins.push(r); } true });
        for y in (4..h).step_by(20) { for x in (4..w).step_by(20) { if wins.iter().any(|r| x >= r.left - 20 && x < r.right + 20 && y >= r.top - 20 && y < r.bottom + 20) { continue; } let c = GetPixel(mem, x, y).0; seen.push([x, y]); grid.push([c & 255, c >> 8 & 255, c >> 16 & 255]); } }
        SelectObject(mem, old); let _ = DeleteObject(bmp.into()); let _ = DeleteDC(mem); ReleaseDC(None, dc);
        println!("{}", serde_json::json!({ "atras": kids, "pontos": seen, "cores": grid, "tela": [w, h] }));
    }
}
fn main() {
    if std::env::args().nth(1).as_deref() == Some("tela") { return tela(); }
    // laço: os tempos dos quadros em três voltas têm de seguir iguais, sem buraco na virada
    if std::env::args().nth(1).as_deref() == Some("laco") {
        let g = Gpu::new().unwrap();
        for f in std::env::args().skip(2) {
            let (v, t0) = (Video::open(&g, Path::new(&f)).unwrap(), std::time::Instant::now());
            let at: Vec<i64> = v.frames.iter().take(1300).map(|f| f.at).collect();
            let d: Vec<i64> = at.windows(2).map(|w| w[1] - w[0]).collect();
            println!("{}: {} quadros em {} ms, até {:.1} s; intervalo de {:.1} a {:.1} ms", Path::new(&f).file_name().unwrap().to_string_lossy(), at.len(), t0.elapsed().as_millis(), *at.last().unwrap() as f64 / 1e7, *d.iter().min().unwrap() as f64 / 1e4, *d.iter().max().unwrap() as f64 / 1e4);
        }
        return;
    }
    unsafe { let _ = windows::Win32::System::Com::CoInitializeEx(None, windows::Win32::System::Com::COINIT_MULTITHREADED); }
    let cs: Vec<Value> = serde_json::from_str(&std::fs::read_to_string(std::env::args().nth(1).unwrap()).unwrap()).unwrap();
    let g = Gpu::new().unwrap();
    let mut o = std::io::stdout().lock();
    for c in cs {
        let (f, tr, n) = (c["file"].as_str().unwrap(), Transform::from(&c["tr"]), c["n"].as_u64().unwrap_or(0));
        let (w, h) = (c["w"].as_u64().unwrap() as u32, c["h"].as_u64().unwrap() as u32);
        let p = Path::new(f);
        let mut hold = None;
        let pic = if f.ends_with(".mp4") { Video::open(&g, p).ok().and_then(|v| v.frames.iter().nth(n as usize)).map(|f| { let p = f.pic.clone(); hold = Some(f); p }) }
        else if let Ok(Some(mut gif)) = image::Gif::open(p) { for _ in 0..=n { gif.advance().unwrap(); } g.texture(gif.size().0, gif.size().1, gif.pixels(), true).ok().map(|t| t.1) }
        else { image::still(p).ok().and_then(|s| g.texture(s.w, s.h, &s.px, true).ok()).map(|t| t.1) };
        if pic.is_none() { eprintln!("não abriu: {f}"); }
        o.write_all(&picture(&g, w, h, pic.as_ref().map(|p| (p, c["fit"].as_str().unwrap(), &tr))).unwrap()).unwrap();
        drop(hold);
    }
}
