//! Captura de tela de baixa latência para o Ambiente da Tela, numa thread própria.
//! DXGI Desktop Duplication: o Windows entrega o quadro da tela na placa de vídeo assim que ele muda; a própria
//! placa reduz a imagem (mipmaps = média de blocos 2×2 repetida) e só uma miniatura (~120×68) vem para a CPU.
use crate::base::i18n::I18n;
use serde_json::json;
use std::{sync::{mpsc::{channel, Receiver, Sender, TryRecvError}, Arc}, time::{Duration, Instant}};
use windows::{core::{Interface, HRESULT}, Win32::{Foundation::HMODULE, Graphics::{Direct3D::D3D_DRIVER_TYPE_UNKNOWN, Direct3D11::*, Dxgi::{Common::*, *}}}};

/// Miniatura em RGBA, sem enchimento nas linhas.
pub struct Shot { pub w: u32, pub h: u32, pub data: Vec<u8> }
pub enum Event { Frame(Shot), Started { w: u32, h: u32, screen: (u32, u32) }, Failed(String), /** a thread caiu */ Died }
pub type Out = Arc<dyn Fn(Event) + Send + Sync>;
fn hex(c: HRESULT) -> String { format!("0x{:X}", c.0 as u32) }

struct Dup { ctx: ID3D11DeviceContext, dup: IDXGIOutputDuplication, mip: ID3D11Texture2D, srv: ID3D11ShaderResourceView, staging: ID3D11Texture2D, turn: u32, full: (u32, u32), level: u32, sw: u32, sh: u32 }
/// Nível de mip com largura perto de 120 px: 1920→120 (nível 4), 2560→160, 3840→120 (nível 5).
pub fn level(w: u32, h: u32) -> u32 { let mut l = 0; while w >> (l + 1) >= 100 && h >> (l + 1) >= 40 { l += 1; } l }
fn open(i: &I18n) -> Result<Dup, String> {
    let code = |k: &str, e: &windows::core::Error| i.tv(k, json!({ "code": hex(e.code()) }).as_object());
    unsafe {
        let factory: IDXGIFactory1 = CreateDXGIFactory1().map_err(|_| i.t("capture.noDxgi"))?;
        // monitor principal: o que contém o ponto 0,0; o dispositivo tem de ser da placa dele
        let find = || {
            let mut a = 0;
            while let Ok(ad) = factory.EnumAdapters(a) {
                let mut n = 0;
                while let Ok(o) = ad.EnumOutputs(n) {
                    let r = o.GetDesc().unwrap_or_default().DesktopCoordinates;
                    if r.left <= 0 && r.top <= 0 && r.right > 0 && r.bottom > 0 { return Some((ad, o)); }
                    n += 1;
                }
                a += 1;
            }
            None
        };
        let (adapter, output) = find().ok_or_else(|| i.t("capture.noMonitor"))?;
        // sem as threads internas do driver: para um quadro tão pequeno elas só gastam CPU
        let (mut dev, mut ctx) = (None, None);
        D3D11CreateDevice(&adapter, D3D_DRIVER_TYPE_UNKNOWN, HMODULE::default(), D3D11_CREATE_DEVICE_BGRA_SUPPORT, None, D3D11_SDK_VERSION, Some(&mut dev), None, Some(&mut ctx)).map_err(|e| code("capture.noD3d", &e))?;
        let (Some(dev), Some(ctx)): (Option<ID3D11Device>, Option<ID3D11DeviceContext>) = (dev, ctx) else { return Err(i.t("capture.noDxgi")) };
        // Output5 (Windows 10 1703+): pede BGRA 8 bits mesmo com HDR ligado; senão, o caminho clássico
        let dup = match output.cast::<IDXGIOutput5>().and_then(|o| o.DuplicateOutput1(&dev, 0, &[DXGI_FORMAT_B8G8R8A8_UNORM])) {
            Ok(d) => d,
            Err(_) => output.cast::<IDXGIOutput1>().map_err(|_| i.t("capture.noDuplication"))?.DuplicateOutput(&dev).map_err(|e| code("capture.duplicateFailed", &e))?,
        };
        let d = dup.GetDesc();
        // monitor girado: o Windows diz o tamanho como se vê, mas entrega a imagem deitada (sem o giro)
        let turn = match d.Rotation { DXGI_MODE_ROTATION_ROTATE90 => 90, DXGI_MODE_ROTATION_ROTATE180 => 180, DXGI_MODE_ROTATION_ROTATE270 => 270, _ => 0 };
        let (w, h) = if turn == 90 || turn == 270 { (d.ModeDesc.Height, d.ModeDesc.Width) } else { (d.ModeDesc.Width, d.ModeDesc.Height) };
        let level = level(w, h);
        let (sw, sh) = ((w >> level).max(1), (h >> level).max(1));
        let texture = |w, h, mips, usage, bind: i32, cpu: i32, misc: i32| {
            let t = D3D11_TEXTURE2D_DESC { Width: w, Height: h, MipLevels: mips, ArraySize: 1, Format: DXGI_FORMAT_B8G8R8A8_UNORM, SampleDesc: DXGI_SAMPLE_DESC { Count: 1, Quality: 0 }, Usage: usage, BindFlags: bind as u32, CPUAccessFlags: cpu as u32, MiscFlags: misc as u32 };
            let mut o = None;
            dev.CreateTexture2D(&t, None, Some(&mut o)).map_err(|e| code("capture.textureFailed", &e))?;
            o.ok_or_else(|| i.t("capture.mipsFailed"))
        };
        let mip = texture(w, h, level + 1, D3D11_USAGE_DEFAULT, D3D11_BIND_SHADER_RESOURCE.0 | D3D11_BIND_RENDER_TARGET.0, 0, D3D11_RESOURCE_MISC_GENERATE_MIPS.0)?;
        let mut srv = None;
        dev.CreateShaderResourceView(&mip, None, Some(&mut srv)).map_err(|_| i.t("capture.mipsFailed"))?;
        let staging = texture(sw, sh, 1, D3D11_USAGE_STAGING, 0, D3D11_CPU_ACCESS_READ.0, 0)?;
        Ok(Dup { ctx, dup, mip, srv: srv.ok_or_else(|| i.t("capture.mipsFailed"))?, staging, turn, full: (w, h), level, sw, sh })
    }
}
/// BGRA com linhas de `pitch` bytes → RGBA de pé, com alfa 255.
pub fn upright(bgra: &[u8], pitch: usize, w: usize, h: usize, turn: u32) -> Shot {
    let mut data = vec![255u8; w * h * 4];
    if turn == 0 {
        for (o, s) in data.chunks_exact_mut(w * 4).zip(bgra.chunks(pitch)) { for (o, s) in o.chunks_exact_mut(4).zip(s.chunks_exact(4)) { o[0] = s[2]; o[1] = s[1]; o[2] = s[0]; } }
        return Shot { w: w as u32, h: h as u32, data };
    }
    let (ow, oh) = if turn == 180 { (w, h) } else { (h, w) };
    for y in 0..h { for x in 0..w {
        let (ox, oy) = match turn { 90 => (h - 1 - y, x), 180 => (w - 1 - x, h - 1 - y), _ => (y, w - 1 - x) };
        let (o, s) = ((oy * ow + ox) * 4, y * pitch + x * 4);
        data[o] = bgra[s + 2]; data[o + 1] = bgra[s + 1]; data[o + 2] = bgra[s];
    } }
    Shot { w: ow as u32, h: oh as u32, data }
}
enum Grab { Frame(Shot), Nothing, Lost }
impl Dup {
    /// Espera até `ms` por um quadro novo.
    fn grab(&self, ms: u32, i: &I18n) -> Result<Grab, String> {
        unsafe {
            let (mut info, mut res) = (DXGI_OUTDUPL_FRAME_INFO::default(), None);
            match self.dup.AcquireNextFrame(ms, &mut info, &mut res) {
                Err(e) if e.code() == DXGI_ERROR_WAIT_TIMEOUT => return Ok(Grab::Nothing),
                Err(e) if e.code() == DXGI_ERROR_ACCESS_LOST => return Ok(Grab::Lost), // resolução trocada, UAC, tela cheia exclusiva…
                Err(e) => return Err(i.tv("capture.grabFailed", json!({ "code": hex(e.code()) }).as_object())),
                Ok(()) => {}
            }
            let tex = res.and_then(|r| r.cast::<ID3D11Texture2D>().ok());
            if let Some(t) = &tex { self.ctx.CopySubresourceRegion(&self.mip, 0, 0, 0, 0, t, 0, None); }
            let none = tex.is_none();
            drop(tex);
            let _ = self.dup.ReleaseFrame();
            if none { return Ok(Grab::Nothing); }
            self.ctx.GenerateMips(&self.srv);
            self.ctx.CopySubresourceRegion(&self.staging, 0, 0, 0, 0, &self.mip, self.level, None);
            let mut m = D3D11_MAPPED_SUBRESOURCE::default();
            if self.ctx.Map(&self.staging, 0, D3D11_MAP_READ, 0, Some(&mut m)).is_err() { return Ok(Grab::Nothing); }
            let (w, h, pitch) = (self.sw as usize, self.sh as usize, m.RowPitch as usize);
            let shot = upright(std::slice::from_raw_parts(m.pData.cast(), pitch * (h - 1) + w * 4), pitch, w, h, self.turn);
            self.ctx.Unmap(&self.staging, 0);
            Ok(Grab::Frame(shot))
        }
    }
}

/// Teto de quadros por segundo (30, 60 ou 120, ajuste "Taxa de captura").
pub fn rate(v: f64) -> f64 { if v.is_nan() || v == 0.0 { 60.0 } else { v.clamp(30.0, 120.0) } }
struct Start { fps: f64, i18n: I18n }
/// A captura ligada. Ao ser descartada, para e solta a tela.
pub struct Screen(Sender<Start>);
impl Screen {
    pub fn new(out: Out) -> Self {
        let (tx, rx) = channel();
        let _ = std::thread::Builder::new().name("Alado captura".into()).spawn(move || { let _fell = Fell(out.clone()); run(&rx, &out); });
        Self(tx)
    }
    /// Liga ou, se já está ligada, só troca o teto e confirma.
    pub fn start(&self, fps: f64, i18n: I18n) { let _ = self.0.send(Start { fps: rate(fps), i18n }); }
}
struct Fell(Out);
impl Drop for Fell { fn drop(&mut self) { if std::thread::panicking() { (self.0)(Event::Died); } } }

// Cada volta espera o PRÓXIMO quadro do Windows (AcquireNextFrame bloqueia sem gastar CPU) e o lê assim que ele existe.
// `fps` é só o teto: abaixo dele, o monitor e o conteúdo da tela ditam o ritmo; tela parada = nenhum quadro, nenhum trabalho.
fn run(rx: &Receiver<Start>, out: &Out) {
    let mut on: Option<Dup> = None;
    let (mut fps, mut i18n) = (60.0, None);
    let mut wait = Duration::ZERO;
    loop {
        std::thread::sleep(wait); // relógio de alta precisão: passar do ponto perderia o próximo quadro do monitor
        let m = if on.is_none() { rx.recv().map_err(|_| TryRecvError::Disconnected) } else { rx.try_recv() };
        match m {
            Err(TryRecvError::Disconnected) => return,
            Err(TryRecvError::Empty) => {}
            Ok(s) => {
                fps = s.fps;
                if on.is_none() { match open(&s.i18n) { Ok(d) => on = Some(d), Err(e) => { out(Event::Failed(e)); continue; } } }
                i18n = Some(s.i18n);
                if let Some(d) = &on { out(Event::Started { w: d.sw, h: d.sh, screen: d.full }); }
            }
        }
        let (Some(d), Some(i)) = (&on, &i18n) else { continue };
        let t = Instant::now();
        wait = Duration::ZERO;
        match d.grab(100, i) {
            Ok(Grab::Frame(s)) => { out(Event::Frame(s)); wait = Duration::from_millis((1000.0 / fps - t.elapsed().as_millis() as f64).max(0.0) as u64); }
            Ok(Grab::Nothing) => {}
            Ok(Grab::Lost) => { on = None; match open(i) { Ok(d) => on = Some(d), Err(e) => out(Event::Failed(e)) } }
            Err(e) => { on = None; out(Event::Failed(e)); }
        }
    }
}
