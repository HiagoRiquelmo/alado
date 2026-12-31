//! Miniaturas feitas pelo Windows (as mesmas do Explorador), em PNG.
use std::path::Path;
use windows::{core::*, Win32::{Foundation::*, Graphics::{Gdi::*, Imaging::*}, System::Com::{StructuredStorage::*, *}, UI::Shell::*}};

/// Miniatura de até `size` pixels, ou None se o Windows não souber fazer uma para o arquivo.
pub fn png(file: &Path, size: u32) -> Option<Vec<u8>> {
    // thread própria: o COM fica isolado do modo usado por quem chama
    std::thread::scope(|s| s.spawn(|| unsafe {
        CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok().ok()?;
        let r = make(file, size).map_err(|e| crate::warn!("Miniatura de {}: {e}", file.display())).ok();
        CoUninitialize();
        r
    }).join().ok().flatten())
}
pub fn library(file: &Path) -> Option<Vec<u8>> { png(file, 320) }

unsafe fn make(file: &Path, size: u32) -> Result<Vec<u8>> {
    let (w, h, px) = pixels(file, size)?;
    encode(w, h, &px)
}
/// Ícone de um programa (32 px) em PNG.
pub fn icon(exe: &str) -> Option<Vec<u8>> {
    let exe = HSTRING::from(exe);
    std::thread::spawn(move || unsafe {
        CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok().ok()?;
        let r = icon_png(&exe).ok();
        CoUninitialize();
        r
    }).join().ok().flatten()
}
unsafe fn icon_png(exe: &HSTRING) -> Result<Vec<u8>> {
    let mut i = SHFILEINFOW::default();
    if SHGetFileInfoW(exe, Default::default(), Some(&mut i), size_of::<SHFILEINFOW>() as u32, SHGFI_ICON | SHGFI_LARGEICON) == 0 { return Err(E_FAIL.into()); }
    let r = (|| {
        let f: IWICImagingFactory = CoCreateInstance(&CLSID_WICImagingFactory, None, CLSCTX_INPROC_SERVER)?;
        let b = f.CreateBitmapFromHICON(i.hIcon)?;
        let (mut w, mut h) = (0, 0);
        b.GetSize(&mut w, &mut h)?;
        let mut px = vec![0u8; (w * h * 4) as usize];
        WICConvertBitmapSource(&GUID_WICPixelFormat32bppBGRA, &b)?.CopyPixels(std::ptr::null(), w * 4, &mut px)?;
        encode(w, h, &px)
    })();
    let _ = windows::Win32::UI::WindowsAndMessaging::DestroyIcon(i.hIcon);
    r
}
unsafe fn encode(w: u32, h: u32, px: &[u8]) -> Result<Vec<u8>> {
    let f: IWICImagingFactory = CoCreateInstance(&CLSID_WICImagingFactory, None, CLSCTX_INPROC_SERVER)?;
    let st = CreateStreamOnHGlobal(HGLOBAL::default(), true)?;
    let enc = f.CreateEncoder(&GUID_ContainerFormatPng, std::ptr::null())?;
    enc.Initialize(&st, WICBitmapEncoderNoCache)?;
    let mut fr = None;
    enc.CreateNewFrame(&mut fr, std::ptr::null_mut())?;
    let fr = fr.ok_or(E_FAIL)?;
    fr.Initialize(None)?;
    fr.SetSize(w, h)?;
    let mut fmt = GUID_WICPixelFormat32bppBGRA;
    fr.SetPixelFormat(&mut fmt)?;
    let src = f.CreateBitmapFromMemory(w, h, &GUID_WICPixelFormat32bppBGRA, w * 4, px)?;
    fr.WriteSource(&src, std::ptr::null())?;
    fr.Commit()?;
    enc.Commit()?;
    let mut stat = STATSTG::default();
    st.Stat(&mut stat, STATFLAG_NONAME)?;
    st.Seek(0, STREAM_SEEK_SET, None)?;
    let mut out = vec![0u8; stat.cbSize as usize];
    st.Read(out.as_mut_ptr().cast(), out.len() as u32, None).ok()?;
    Ok(out)
}

/// Pixels BGRA (transparência não multiplicada).
unsafe fn pixels(file: &Path, size: u32) -> Result<(u32, u32, Vec<u8>)> {
    let item: IShellItem = SHCreateItemFromParsingName(&HSTRING::from(file), None)?;
    let cache: IThumbnailCache = CoCreateInstance(&LocalThumbnailCache, None, CLSCTX_INPROC_SERVER)?;
    let mut sb = None;
    cache.GetThumbnail(&item, size, WTS_SCALETOREQUESTEDSIZE | WTS_SCALEUP, Some(&mut sb), None, None)?;
    let sb = sb.ok_or(E_FAIL)?; // dono do bitmap: precisa viver até o fim da leitura
    let hb = sb.GetSharedBitmap()?;
    let mut b = BITMAP::default();
    if GetObjectW(hb.into(), size_of::<BITMAP>() as i32, Some((&raw mut b).cast())) == 0 { return Err(E_FAIL.into()); }
    let (w, h) = (b.bmWidth, b.bmHeight.abs());
    let mut bi = BITMAPINFO { bmiHeader: BITMAPINFOHEADER { biSize: size_of::<BITMAPINFOHEADER>() as u32, biWidth: w, biHeight: -h, biPlanes: 1, biBitCount: 32, ..Default::default() }, ..Default::default() };
    let mut px = vec![0u8; (w * h * 4) as usize];
    let dc = GetDC(None);
    let n = GetDIBits(dc, hb, 0, h as u32, Some(px.as_mut_ptr().cast()), &mut bi, DIB_RGB_COLORS);
    ReleaseDC(None, dc);
    if n == 0 { return Err(E_FAIL.into()); }
    if px.chunks_exact(4).all(|p| p[3] == 0) { px.chunks_exact_mut(4).for_each(|p| p[3] = 255); } // sem canal de transparência
    Ok((w as u32, h as u32, px))
}
