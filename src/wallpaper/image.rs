//! Imagens paradas e GIF animado, decodificados pelo Windows (WIC). O que só o Chromium faz igual fica de fora (None).
use std::path::Path;
use windows::{core::{Interface, Result, HSTRING}, Win32::{Foundation::{E_FAIL, GENERIC_READ}, Graphics::Imaging::*, System::Com::{StructuredStorage::*, *}}};

/// BGRA com a transparência já multiplicada: sobre o fundo preto, é a própria cor.
pub struct Still { pub w: u32, pub h: u32, pub px: Vec<u8> }
fn factory() -> Result<IWICImagingFactory> { unsafe { CoCreateInstance(&CLSID_WICImagingFactory, None, CLSCTX_INPROC_SERVER) } }
fn number(q: &IWICMetadataQueryReader, name: &str) -> Option<u32> {
    unsafe {
        let mut v = PROPVARIANT::default();
        q.GetMetadataByName(&HSTRING::from(name), &mut v).ok()?;
        PropVariantToUInt32(&v).ok()
    }
}
fn has(b: &[u8], what: &[u8]) -> bool { b.windows(what.len()).any(|w| w == what) }

/// Precisa do Chromium? WebP e PNG animado: o Windows não anima ou depende de um complemento da Loja.
pub fn needs_browser(file: &Path) -> bool {
    use std::io::Read;
    let ext = file.extension().unwrap_or_default().to_string_lossy().to_lowercase();
    if ext == "webp" || ext == "apng" || ext == "webm" { return true; }
    if ext != "png" { return false; }
    let mut b = vec![];
    let _ = std::fs::File::open(file).map(|f| f.take(1 << 20).read_to_end(&mut b));
    has(&b, b"acTL")
}

pub fn still(file: &Path) -> Result<Still> {
    unsafe {
        let f = factory()?;
        let d = f.CreateDecoderFromFilename(&HSTRING::from(file), None, GENERIC_READ, WICDecodeMetadataCacheOnDemand)?;
        let fr = d.GetFrame(0)?;
        let format = fr.GetPixelFormat()?;
        if format == GUID_WICPixelFormat32bppCMYK { return Err(E_FAIL.into()); }
        let mut src: IWICBitmapSource = fr.cast()?;
        // perfil de cor embutido (câmera, celular): converte para sRGB, como o navegador
        if let Some(s) = srgb(&f, &fr, &src) { src = s; }
        // foto de celular gravada de lado
        let turn = fr.GetMetadataQueryReader().ok().and_then(|q| number(&q, "System.Photo.Orientation")).unwrap_or(1);
        let how = match turn { 2 => WICBitmapTransformFlipHorizontal, 3 => WICBitmapTransformRotate180, 4 => WICBitmapTransformFlipVertical, 5 => WICBitmapTransformOptions(WICBitmapTransformRotate270.0 | WICBitmapTransformFlipHorizontal.0), 6 => WICBitmapTransformRotate90, 7 => WICBitmapTransformOptions(WICBitmapTransformRotate90.0 | WICBitmapTransformFlipHorizontal.0), 8 => WICBitmapTransformRotate270, _ => WICBitmapTransformRotate0 };
        let mut src = WICConvertBitmapSource(&GUID_WICPixelFormat32bppPBGRA, &src)?;
        if how != WICBitmapTransformRotate0 {
            let whole = f.CreateBitmapFromSource(&src, WICBitmapCacheOnLoad)?; // girar linha a linha do arquivo seria lentíssimo
            let r = f.CreateBitmapFlipRotator()?;
            r.Initialize(&whole, how)?;
            src = r.cast()?;
        }
        let (mut w, mut h) = (0, 0);
        src.GetSize(&mut w, &mut h)?;
        // maior que o limite da placa de vídeo: reduz
        let max = w.max(h);
        if max > 16384 {
            let k = |v: u32| ((u64::from(v) * 16384 / u64::from(max)) as u32).max(1);
            let s = f.CreateBitmapScaler()?;
            s.Initialize(&src, k(w), k(h), WICBitmapInterpolationModeFant)?;
            (w, h) = (k(w), k(h));
            src = s.cast()?;
        }
        let mut px = vec![0u8; w as usize * h as usize * 4];
        src.CopyPixels(std::ptr::null(), w * 4, &mut px)?;
        Ok(Still { w, h, px })
    }
}
unsafe fn srgb(f: &IWICImagingFactory, fr: &IWICBitmapFrameDecode, src: &IWICBitmapSource) -> Option<IWICBitmapSource> {
    let mut n = 0;
    fr.GetColorContexts(&mut [], &mut n).ok()?;
    if n == 0 { return None; }
    let mut list: Vec<Option<IWICColorContext>> = (0..n).map(|_| f.CreateColorContext().ok()).collect();
    fr.GetColorContexts(&mut list, &mut n).ok()?;
    let from = list.into_iter().flatten().find(|c| c.GetType().is_ok_and(|t| t == WICColorContextProfile))?;
    let to = f.CreateColorContext().ok()?;
    to.InitializeFromExifColorSpace(1).ok()?;
    let t = f.CreateColorTransformer().ok()?;
    let base = WICConvertBitmapSource(&GUID_WICPixelFormat32bppBGRA, src).ok()?;
    t.Initialize(&base, &from, &to, &GUID_WICPixelFormat32bppBGRA).ok()?;
    t.cast().ok()
}

/// GIF animado: um quadro por vez, montado sobre os anteriores.
pub struct Gif { d: IWICBitmapDecoder, count: u32, next: u32, w: u32, h: u32, canvas: Vec<u8>, saved: Option<Vec<u8>>, undo: Option<(u32, [u32; 4])>, /** voltas que faltam; None: sem fim */ left: Option<u32> }
impl Gif {
    /// None: tem um quadro só.
    pub fn open(file: &Path) -> Result<Option<Gif>> {
        unsafe {
            let d = factory()?.CreateDecoderFromFilename(&HSTRING::from(file), None, GENERIC_READ, WICDecodeMetadataCacheOnDemand)?;
            let count = d.GetFrameCount()?;
            if count < 2 { return Ok(None); }
            let q = d.GetMetadataQueryReader()?;
            let (w, h) = (number(&q, "/logscrdesc/Width").unwrap_or(0), number(&q, "/logscrdesc/Height").unwrap_or(0));
            if w == 0 || h == 0 { return Err(E_FAIL.into()); }
            let left = match loops(&std::fs::read(file)?) { None => Some(0), Some(0) => None, Some(n) => Some(n) };
            Ok(Some(Gif { d, count, next: 0, w, h, canvas: vec![0; (w * h * 4) as usize], saved: None, undo: None, left }))
        }
    }
    pub fn size(&self) -> (u32, u32) { (self.w, self.h) }
    pub fn pixels(&self) -> &[u8] { &self.canvas }
    /// Monta o próximo quadro em `pixels` e devolve por quantos milissegundos ele fica; None: a animação acabou.
    pub fn advance(&mut self) -> Result<Option<u32>> {
        if self.next == self.count {
            match &mut self.left { Some(0) => return Ok(None), Some(n) => *n -= 1, None => {} }
            self.next = 0; self.undo = None; self.saved = None;
            self.canvas.fill(0);
        }
        // desfaz o quadro anterior do jeito que ele pediu
        if let Some((how, r)) = self.undo.take() {
            if how == 3 { if let Some(s) = self.saved.take() { self.canvas = s; } }
            if how == 2 { for y in r[1]..(r[1] + r[3]).min(self.h) { let a = ((y * self.w + r[0].min(self.w)) * 4) as usize; let b = ((y * self.w + (r[0] + r[2]).min(self.w)) * 4) as usize; self.canvas[a..b].fill(0); } }
        }
        unsafe {
            let f = self.d.GetFrame(self.next)?;
            let q = f.GetMetadataQueryReader()?;
            let n = |k: &str| number(&q, k).unwrap_or(0);
            let (mut w, mut h) = (0, 0);
            f.GetSize(&mut w, &mut h)?;
            let r = [n("/imgdesc/Left"), n("/imgdesc/Top"), w, h];
            let (how, delay) = (n("/grctlext/Disposal"), n("/grctlext/Delay") * 10);
            if how == 3 { self.saved = Some(self.canvas.clone()); }
            let mut px = vec![0u8; (w * h * 4) as usize];
            WICConvertBitmapSource(&GUID_WICPixelFormat32bppPBGRA, &f)?.CopyPixels(std::ptr::null(), w * 4, &mut px)?;
            for y in 0..h.min(self.h.saturating_sub(r[1])) { for x in 0..w.min(self.w.saturating_sub(r[0])) {
                let s = ((y * w + x) * 4) as usize;
                if px[s + 3] != 0 { let o = (((y + r[1]) * self.w + x + r[0]) * 4) as usize; self.canvas[o..o + 4].copy_from_slice(&px[s..s + 4]); }
            } }
            self.undo = Some((how, r));
            self.next += 1;
            Ok(Some(if delay <= 10 { 100 } else { delay })) // rápido demais vira 100 ms, como nos navegadores
        }
    }
}
/// Repetições pedidas pelo arquivo (extensão NETSCAPE2.0): None sem a extensão (toca uma vez), 0 para sempre.
fn loops(b: &[u8]) -> Option<u32> {
    let i = [&b"NETSCAPE2.0"[..], b"ANIMEXTS1.0"].iter().find_map(|k| b.windows(11).position(|w| w == *k))? + 11;
    (b.get(i) == Some(&3) && b.get(i + 1) == Some(&1)).then(|| u32::from(b[i + 2]) | u32::from(b[i + 3]) << 8)
}
