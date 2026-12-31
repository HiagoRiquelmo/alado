//! Toca o arquivo numa janela, numa thread própria: a thread da janela nunca espera pelo desenho (ela divide a fila de
//! entrada com o Explorer, e uma espera ali travaria a área de trabalho).
use super::{gpu::{Gpu, Pic, Surface}, image, video::{Frame, Video}};
use crate::base::transform::Transform;
use std::{path::PathBuf, sync::mpsc::{channel, Receiver, RecvTimeoutError, Sender, TryRecvError}, thread::JoinHandle, time::{Duration, Instant}};
use windows::{core::Result, Win32::{Foundation::HWND, Graphics::Direct3D11::ID3D11Texture2D, System::Com::*, UI::WindowsAndMessaging::{PeekMessageW, MSG, PM_NOREMOVE}}};

enum Cmd { Pause(bool), Transform(Transform) }
pub enum Told { /** primeiro quadro na tela */ Ready, /** só o Chromium toca este arquivo */ Unsupported }
#[derive(Clone)]
pub struct What { pub file: PathBuf, pub video: bool, pub fit: String, pub transform: Transform }
pub struct Player { tx: Option<Sender<Cmd>>, thread: Option<JoinHandle<()>> }
impl Player {
    pub fn new(hwnd: HWND, w: u32, h: u32, what: What, told: impl Fn(Told) + Send + 'static) -> Player {
        let (tx, rx) = channel();
        let hwnd = hwnd.0 as isize;
        let thread = std::thread::Builder::new().name("Alado papel de parede".into()).spawn(move || {
            unsafe { let _ = CoInitializeEx(None, COINIT_MULTITHREADED); }
            run(HWND(hwnd as _), w, h, what, &rx, &told);
        }).ok();
        Player { tx: Some(tx), thread }
    }
    fn send(&self, c: Cmd) { if let Some(t) = &self.tx { let _ = t.send(c); } }
    pub fn pause(&self, on: bool) { self.send(Cmd::Pause(on)); }
    pub fn transform(&self, t: Transform) { self.send(Cmd::Transform(t)); }
}
/// Para e solta o arquivo e a placa de vídeo.
impl Drop for Player { fn drop(&mut self) { 
    self.tx = None;
    let Some(t) = self.thread.take() else { return };
    // enquanto espera, atende o que a outra thread manda para a janela: sem isso as duas poderiam se esperar para sempre
    let start = Instant::now();
    while !t.is_finished() && start.elapsed() < Duration::from_secs(3) { unsafe { let _ = PeekMessageW(&mut MSG::default(), None, 0, 0, PM_NOREMOVE); } std::thread::sleep(Duration::from_millis(1)); }
} }

enum Media { Video(Video, /** o próximo, esperando a hora dele */ Option<Frame>), Gif(image::Gif, ID3D11Texture2D), Still }
struct Stage { gpu: Gpu, out: Surface, media: Media, pic: Pic, _shown: Option<Frame> }
fn open(hwnd: HWND, w: u32, h: u32, what: &What) -> Result<Stage> {
    let gpu = Gpu::new()?;
    let (media, pic, shown) = if what.video {
        let v = Video::open(&gpu, &what.file)?;
        let f = v.frames.recv().map_err(|_| windows::Win32::Foundation::E_FAIL)?;
        (Media::Video(v, None), f.pic.clone(), Some(f))
    } else if let Some(g) = if what.file.extension().is_some_and(|e| e.eq_ignore_ascii_case("gif")) { image::Gif::open(&what.file)? } else { None } {
        let (t, p) = gpu.texture(g.size().0, g.size().1, g.pixels(), true)?;
        (Media::Gif(g, t), p, None)
    } else {
        let s = image::still(&what.file)?;
        (Media::Still, gpu.texture(s.w, s.h, &s.px, true)?.1, None)
    };
    Ok(Stage { out: Surface::new(&gpu, hwnd, w, h)?, gpu, media, pic, _shown: shown })
}
/// Espera um pedido até `end` (None: para sempre). O relógio fino do Windows só vale para dormir, não para esperar pedidos.
fn wait(rx: &Receiver<Cmd>, end: Option<Instant>) -> std::result::Result<Cmd, RecvTimeoutError> {
    let Some(end) = end else { return rx.recv().map_err(|_| RecvTimeoutError::Disconnected) };
    let left = end.saturating_duration_since(Instant::now());
    if left > Duration::from_millis(45) { return rx.recv_timeout(left - Duration::from_millis(20)); }
    std::thread::sleep(left);
    rx.try_recv().map_err(|e| if e == TryRecvError::Disconnected { RecvTimeoutError::Disconnected } else { RecvTimeoutError::Timeout })
}
fn run(hwnd: HWND, w: u32, h: u32, mut what: What, rx: &Receiver<Cmd>, told: &dyn Fn(Told)) {
    if image::needs_browser(&what.file) { return told(Told::Unsupported); }
    let (mut ready, mut paused, mut fails) = (false, false, 0);
    'open: loop {
        let mut s = match open(hwnd, w, h, &what) {
            Ok(s) => s,
            // a placa de vídeo pode estar reiniciando: insiste se já tocou antes
            Err(e) => {
                eprintln!("papel de parede: {e}");
                fails += 1;
                if !ready || fails > 10 { return told(Told::Unsupported); }
                match rx.recv_timeout(Duration::from_secs(1)) { Err(RecvTimeoutError::Disconnected) => return, Ok(Cmd::Pause(p)) => paused = p, Ok(Cmd::Transform(t)) => what.transform = t, _ => {} }
                continue;
            }
        };
        let opened = Instant::now();
        let mut zero = Instant::now(); // quando o vídeo (ou o quadro atual do GIF) começou
        let mut hold: Option<Instant> = paused.then_some(zero); // pausado desde
        let mut gif_for = None; // quanto o quadro atual do GIF fica; None: parou no último
        if let Media::Gif(g, t) = &mut s.media { match g.advance() { Ok(d) => { gif_for = d; s.gpu.fill(t, &s.pic, g.pixels()); } Err(_) => return told(Told::Unsupported) } }
        let mut draw = true;
        loop {
            if draw {
                if s.out.show(&s.gpu, Some((&s.pic, &what.fit, &what.transform))).is_err() { drop(s); continue 'open; } // placa de vídeo reiniciada ou trocada
                draw = false;
                if !ready { ready = true; told(Told::Ready); }
                if opened.elapsed() > Duration::from_secs(5) { fails = 0; }
            }
            let mut lost = false;
            let next = if hold.is_some() { None } else {
                match &mut s.media {
                    Media::Still => None,
                    Media::Gif(..) => gif_for.map(|d| zero + Duration::from_millis(u64::from(d))),
                    Media::Video(v, next) => {
                        if next.is_none() { match v.frames.recv() { Ok(f) => *next = Some(f), Err(_) => lost = true } }
                        next.as_ref().map(|f| zero + Duration::from_nanos(f.at as u64 * 100))
                    }
                }
            };
            if lost { drop(s); fails += 1; if fails > 3 { return told(Told::Unsupported); } continue 'open; }
            match wait(rx, next) {
                Err(RecvTimeoutError::Disconnected) => return,
                Err(RecvTimeoutError::Timeout) => {}
                Ok(Cmd::Transform(t)) => { what.transform = t; draw = true; }
                Ok(Cmd::Pause(p)) => {
                    paused = p;
                    // o último quadro continua na tela; ao voltar, segue de onde parou
                    match (p, hold) { (true, None) => hold = Some(Instant::now()), (false, Some(t)) => { zero += t.elapsed(); hold = None; } _ => {} }
                }
            }
            if hold.is_some() || next.is_none_or(|t| t > Instant::now()) { continue; }
            match &mut s.media {
                Media::Still => {}
                Media::Gif(g, t) => match g.advance() {
                    Ok(Some(d)) => { zero = if zero.elapsed() > Duration::from_secs(1) + Duration::from_millis(u64::from(gif_for.unwrap_or(0))) { Instant::now() } else { zero + Duration::from_millis(u64::from(gif_for.unwrap_or(0))) }; gif_for = Some(d); s.gpu.fill(t, &s.pic, g.pixels()); draw = true; }
                    _ => gif_for = None,
                },
                Media::Video(v, next) => {
                    let mut f = next.take();
                    // atrasado: pula para o mais novo que já devia estar na tela; muito atrasado (PC voltou da suspensão): acerta o relógio
                    let now = zero.elapsed().as_nanos() as i64 / 100;
                    if let Some(c) = &f { if now - c.at > 5_000_000 { zero += Duration::from_nanos((now - c.at) as u64 * 100); } }
                    let now = zero.elapsed().as_nanos() as i64 / 100;
                    while let Ok(n) = v.frames.try_recv() { if n.at <= now { f = Some(n); } else { *next = Some(n); break; } }
                    if let Some(f) = f { s.pic = f.pic.clone(); s._shown = Some(f); draw = true; }
                }
            }
        }
    }
}
