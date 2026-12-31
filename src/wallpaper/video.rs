//! Vídeo em laço pelo Media Foundation, decodificado na placa de vídeo. Uma thread lê adiantado alguns quadros; no fim do
//! arquivo ela volta ao começo enquanto os últimos ainda estão na fila, e a virada não trava.
use super::gpu::{matrix, Gpu, Matrix, Pic};
use std::{path::Path, sync::mpsc::{sync_channel, Receiver, SyncSender}};
use windows::{core::{Interface, Result, GUID, HSTRING}, Win32::{Foundation::{E_FAIL, E_NOTIMPL}, Graphics::{Direct3D11::*, Dxgi::Common::*}, Media::MediaFoundation::*, System::Com::*}};

/// Um quadro pronto. `sample` segura a textura do decodificador até o quadro sair da tela.
pub struct Frame { pub pic: Pic, /** 100 ns desde o começo, sem voltar a zero nas voltas */ pub at: i64, _sample: IMFSample }
unsafe impl Send for Frame {}
pub struct Video { pub frames: Receiver<Frame> }

const FIRST: u32 = MF_SOURCE_READER_FIRST_VIDEO_STREAM.0 as u32;
struct Reader { gpu: Gpu, r: IMFSourceReader, _manager: IMFDXGIDeviceManager, yuv: Matrix, tex: (u32, u32), used: (u32, u32), size: (f64, f64), turn: u32, sd: bool }
unsafe impl Send for Reader {}

fn pair(t: &IMFMediaType, k: &GUID) -> Option<(u32, u32)> { unsafe { t.GetUINT64(k) }.ok().map(|v| ((v >> 32) as u32, v as u32)) }
impl Reader {
    unsafe fn open(gpu: &Gpu, file: &Path) -> Result<Reader> {
        let (mut token, mut man, mut at) = (0, None, None);
        MFCreateDXGIDeviceManager(&mut token, &mut man)?;
        let man = man.ok_or(E_FAIL)?;
        man.ResetDevice(&gpu.dev, token)?;
        MFCreateAttributes(&mut at, 4)?;
        let at = at.ok_or(E_FAIL)?;
        at.SetUnknown(&MF_SOURCE_READER_D3D_MANAGER, &man)?;
        at.SetUINT32(&MF_READWRITE_ENABLE_HARDWARE_TRANSFORMS, 1)?;
        at.SetUINT32(&MF_SOURCE_READER_D3D11_BIND_FLAGS, (D3D11_BIND_SHADER_RESOURCE.0 | D3D11_BIND_DECODER.0) as u32)?;
        let r = MFCreateSourceReaderFromURL(&HSTRING::from(file), &at)?;
        r.SetStreamSelection(MF_SOURCE_READER_ALL_STREAMS.0 as u32, false)?;
        r.SetStreamSelection(FIRST, true)?;
        let native = r.GetNativeMediaType(FIRST, 0)?;
        // HDR precisa de conversão de tons, e ela tem de ser a do Chromium
        if let Ok(t) = native.GetUINT32(&MF_MT_TRANSFER_FUNCTION) { if t == MFVideoTransFunc_2084.0 as u32 || t == MFVideoTransFunc_HLG.0 as u32 { return Err(E_NOTIMPL.into()); } }
        let want = MFCreateMediaType()?;
        want.SetGUID(&MF_MT_MAJOR_TYPE, &MFMediaType_Video)?;
        want.SetGUID(&MF_MT_SUBTYPE, &MFVideoFormat_NV12)?;
        r.SetCurrentMediaType(FIRST, None, &want)?;
        let mut me = Reader { gpu: gpu.clone(), r, _manager: man, yuv: Matrix::default(), tex: (0, 0), used: (0, 0), size: (0.0, 0.0), turn: 0, sd: false };
        me.format(&native)?;
        Ok(me)
    }
    unsafe fn format(&mut self, native: &IMFMediaType) -> Result<()> {
        let t = self.r.GetCurrentMediaType(FIRST)?;
        self.tex = pair(&t, &MF_MT_FRAME_SIZE).ok_or(E_FAIL)?;
        self.used = self.tex;
        let mut a = MFVideoArea::default();
        if t.GetBlob(&MF_MT_MINIMUM_DISPLAY_APERTURE, std::slice::from_raw_parts_mut((&raw mut a).cast(), size_of::<MFVideoArea>()), None).is_ok() && a.Area.cx > 0 && a.Area.cy > 0 { self.used = (a.Area.cx as u32, a.Area.cy as u32); }
        let get = |k: &GUID| native.GetUINT32(k).or_else(|_| t.GetUINT32(k)).ok();
        let bt601 = match get(&MF_MT_YUV_MATRIX).unwrap_or(0) as i32 { x if x == MFVideoTransferMatrix_BT601.0 => true, x if x == MFVideoTransferMatrix_BT709.0 => false, 0 => self.used.1 < 720, _ => return Err(E_NOTIMPL.into()) };
        self.sd = match get(&MF_MT_VIDEO_PRIMARIES).unwrap_or(0) as i32 { x if x == MFVideoPrimaries_SMPTE170M.0 || x == MFVideoPrimaries_SMPTE240M.0 => true, 0 => bt601, _ => false };
        self.yuv = matrix(bt601, get(&MF_MT_VIDEO_NOMINAL_RANGE).unwrap_or(0) as i32 == MFNominalRange_0_255.0);
        let (pw, ph) = pair(&t, &MF_MT_PIXEL_ASPECT_RATIO).filter(|p| p.0 > 0 && p.1 > 0).unwrap_or((1, 1));
        self.turn = get(&MF_MT_VIDEO_ROTATION).unwrap_or(0);
        let (w, h) = (f64::from(self.used.0) * f64::from(pw) / f64::from(ph), f64::from(self.used.1));
        self.size = if self.turn == 90 || self.turn == 270 { (h, w) } else { (w, h) };
        Ok(())
    }
    /// Próximo quadro (tempo no arquivo e duração); None no fim.
    unsafe fn next(&mut self) -> Result<Option<(Frame, i64)>> {
        loop {
            let (mut flags, mut at, mut s) = (0u32, 0i64, None);
            self.r.ReadSample(FIRST, 0, None, Some(&mut flags), Some(&mut at), Some(&mut s))?;
            if flags & MF_SOURCE_READERF_ERROR.0 as u32 != 0 { return Err(E_FAIL.into()); }
            if flags & MF_SOURCE_READERF_CURRENTMEDIATYPECHANGED.0 as u32 != 0 { let n = self.r.GetNativeMediaType(FIRST, 0)?; self.format(&n)?; }
            if flags & MF_SOURCE_READERF_ENDOFSTREAM.0 as u32 != 0 { return Ok(None); }
            let Some(s) = s else { continue };
            let dur = s.GetSampleDuration().unwrap_or(333_333);
            let b = s.GetBufferByIndex(0)?;
            let planes = match b.cast::<IMFDXGIBuffer>() {
                Ok(d) => {
                    let mut t: Option<ID3D11Texture2D> = None;
                    d.GetResource(&ID3D11Texture2D::IID, (&raw mut t).cast())?;
                    let t = t.ok_or(E_FAIL)?;
                    let mut td = D3D11_TEXTURE2D_DESC::default();
                    t.GetDesc(&mut td);
                    self.tex = (td.Width, td.Height);
                    self.gpu.planes(&t, d.GetSubresourceIndex()?)?
                }
                Err(_) => self.upload(&s)?, // decodificado pelo processador
            };
            let pic = Pic { planes, yuv: Some(self.yuv), tex: self.tex, used: self.used, size: self.size, turn: self.turn, sd: self.sd };
            return Ok(Some((Frame { pic, at, _sample: s }, dur)));
        }
    }
    unsafe fn upload(&mut self, s: &IMFSample) -> Result<[Option<ID3D11ShaderResourceView>; 2]> {
        let (w, h) = self.tex;
        let b = s.ConvertToContiguousBuffer()?;
        let (mut p, mut n) = (std::ptr::null_mut(), 0u32);
        b.Lock(&mut p, None, Some(&mut n))?;
        // uma textura por quadro: os que já estão na fila não podem mudar
        let r = (|| {
            if (n as usize) < (w * h * 3 / 2) as usize { return Err(E_FAIL.into()); }
            let d = D3D11_TEXTURE2D_DESC { Width: w, Height: h, MipLevels: 1, ArraySize: 1, Format: DXGI_FORMAT_NV12, SampleDesc: DXGI_SAMPLE_DESC { Count: 1, Quality: 0 }, Usage: D3D11_USAGE_IMMUTABLE, BindFlags: D3D11_BIND_SHADER_RESOURCE.0 as u32, CPUAccessFlags: 0, MiscFlags: 0 };
            let mut t = None;
            self.gpu.dev.CreateTexture2D(&d, Some(&D3D11_SUBRESOURCE_DATA { pSysMem: p.cast(), SysMemPitch: w, SysMemSlicePitch: 0 }), Some(&mut t))?;
            self.gpu.planes(&t.ok_or(E_FAIL)?, 0)
        })();
        let _ = b.Unlock();
        r
    }
    unsafe fn rewind(&self) -> Result<()> { self.r.SetCurrentPosition(&GUID::zeroed(), &0i64.into()) }
}

/// Lê sem parar até ninguém mais querer.
unsafe fn run(mut r: Reader, first: (Frame, i64), tx: &SyncSender<Frame>) -> Result<()> {
    let (mut base, mut end, start) = (0i64, first.0.at + first.1, first.0.at);
    if tx.send(Frame { at: 0, ..first.0 }).is_err() { return Ok(()); }
    let mut fresh = false; // já veio algum quadro desde a volta ao começo?
    loop {
        match r.next()? {
            Some((f, d)) => { fresh = true; end = end.max(f.at + d); if tx.send(Frame { at: base + f.at - start, ..f }).is_err() { return Ok(()); } }
            None if fresh || base == 0 => { base += end - start; end = start; fresh = false; r.rewind()?; }
            None => return Err(E_FAIL.into()),
        }
    }
}
/// O Windows tem o Media Foundation? As edições "N" vêm sem ele, e o app não pode depender dele para abrir (build.rs).
fn available() -> bool {
    use windows::{core::w, Win32::System::LibraryLoader::LoadLibraryW};
    [w!("mfplat.dll"), w!("mfreadwrite.dll")].into_iter().all(|d| unsafe { LoadLibraryW(d) }.is_ok())
}
impl Video {
    /// Abre e decodifica o primeiro quadro. Err: o Windows não toca este arquivo.
    pub fn open(gpu: &Gpu, file: &Path) -> Result<Video> {
        if !available() { return Err(E_NOTIMPL.into()); }
        let (tx, frames) = sync_channel(2);
        let (ok, opened) = sync_channel(1);
        let (gpu, file) = (gpu.clone(), file.to_path_buf());
        struct Moved(Gpu);
        unsafe impl Send for Moved {}
        let gpu = Moved(gpu);
        std::thread::Builder::new().name("Alado vídeo".into()).spawn(move || unsafe {
            let gpu = gpu;
            let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
            let first = MFStartup(MF_VERSION, MFSTARTUP_LITE).and_then(|()| Reader::open(&gpu.0, &file)).and_then(|mut r| { let f = r.next()?.ok_or(E_FAIL)?; Ok((r, f)) });
            match first {
                Err(e) => { let _ = ok.send(Err(e)); }
                Ok((r, f)) => { let _ = ok.send(Ok(())); if let Err(e) = run(r, f, &tx) { eprintln!("vídeo: {e}"); } }
            }
        }).map_err(|_| E_FAIL)?;
        opened.recv().map_err(|_| E_FAIL)??;
        Ok(Video { frames })
    }
}
