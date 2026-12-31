//! O som do PC (WASAPI em modo loopback): o que está tocando na saída padrão do Windows, em blocos de ~10 ms.
//! A WebView2 não aceita o pedido de "som do sistema" que o Electron aceitava; por isso o som vem daqui e a ponte
//! (bridge.js) o entrega à página como a mesma faixa de áudio.
use std::{sync::{atomic::{AtomicBool, Ordering}, mpsc::sync_channel, Arc}, time::{Duration, Instant}};
use windows::{core::{Result, GUID}, Win32::{Foundation::{CloseHandle, HANDLE}, Media::{Audio::*, KernelStreaming::WAVE_FORMAT_EXTENSIBLE, Multimedia::{KSDATAFORMAT_SUBTYPE_IEEE_FLOAT, WAVE_FORMAT_IEEE_FLOAT}}, System::{Com::*, Threading::*}}};

/// Um bloco: amostras de 32 bits intercaladas, sempre em dois canais.
pub struct Block { pub rate: u32, pub data: Vec<f32> }
pub enum Event { Block(Block), /** a saída sumiu ou foi trocada */ Ended }
pub type Out = Arc<dyn Fn(Event) + Send + Sync>;
/// O som ligado. Ao ser descartado, para.
pub struct Sound(Arc<AtomicBool>);
impl Drop for Sound { fn drop(&mut self) { self.0.store(true, Ordering::Relaxed); } }

/// Começa a ouvir; volta quando o som já está vindo ou com o erro.
pub fn start(out: Out) -> std::result::Result<Sound, String> {
    let stop = Arc::new(AtomicBool::new(false));
    let (tx, rx) = sync_channel(1);
    let s = stop.clone();
    std::thread::Builder::new().name("Alado som".into()).spawn(move || unsafe {
        let com = CoInitializeEx(None, COINIT_MULTITHREADED);
        let _ = SetThreadPriority(GetCurrentThread(), THREAD_PRIORITY_TIME_CRITICAL);
        match Loopback::open() {
            Err(e) => { let _ = tx.send(Err(e.to_string())); }
            Ok(l) => { let _ = tx.send(Ok(())); if let Err(e) = l.listen(&s, &out) { crate::warn!("Som do PC: {e}"); } if !s.load(Ordering::Relaxed) { out(Event::Ended); } }
        }
        if com.is_ok() { CoUninitialize(); }
    }).map_err(|e| e.to_string())?;
    match rx.recv_timeout(Duration::from_secs(5)) { Ok(r) => r.map(|()| Sound(stop)), Err(_) => { stop.store(true, Ordering::Relaxed); Err("sem resposta do áudio do Windows".into()) } }
}

struct Loopback { devices: IMMDeviceEnumerator, id: String, client: IAudioClient, capture: IAudioCaptureClient, event: HANDLE, rate: u32 }
impl Drop for Loopback { fn drop(&mut self) { unsafe { let _ = self.client.Stop(); let _ = CloseHandle(self.event); } } }
unsafe fn default_id(e: &IMMDeviceEnumerator) -> Result<(IMMDevice, String)> {
    unsafe { let d = e.GetDefaultAudioEndpoint(eRender, eConsole)?; let p = d.GetId()?; let s = p.to_string().unwrap_or_default(); CoTaskMemFree(Some(p.0 as _)); Ok((d, s)) }
}
impl Loopback {
    unsafe fn open() -> Result<Self> {
        unsafe {
            let devices: IMMDeviceEnumerator = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)?;
            let (dev, id) = default_id(&devices)?;
            let client: IAudioClient = dev.Activate(CLSCTX_ALL, None)?;
            let mix = client.GetMixFormat()?;
            let f = *mix;
            let float = u32::from(f.wFormatTag) == WAVE_FORMAT_IEEE_FLOAT || (u32::from(f.wFormatTag) == WAVE_FORMAT_EXTENSIBLE && { let g: GUID = std::ptr::addr_of!((*mix.cast::<WAVEFORMATEXTENSIBLE>()).SubFormat).read_unaligned(); g == KSDATAFORMAT_SUBTYPE_IEEE_FLOAT });
            let rate = f.nSamplesPerSec;
            let ready = float && f.nChannels == 2 && f.wBitsPerSample == 32;
            // saída com outro formato (5.1, 7.1): o Windows mistura para dois canais
            let own = WAVEFORMATEX { wFormatTag: WAVE_FORMAT_IEEE_FLOAT as u16, nChannels: 2, nSamplesPerSec: rate, nAvgBytesPerSec: rate * 8, nBlockAlign: 8, wBitsPerSample: 32, cbSize: 0 };
            let flags = AUDCLNT_STREAMFLAGS_LOOPBACK | AUDCLNT_STREAMFLAGS_EVENTCALLBACK | if ready { 0 } else { AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM | AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY };
            let r = client.Initialize(AUDCLNT_SHAREMODE_SHARED, flags, 1_000_000, 0, if ready { mix } else { &raw const own }, None); // 100 ms de folga; a entrega é a cada ~10 ms
            CoTaskMemFree(Some(mix.cast()));
            r?;
            let event = CreateEventW(None, false, false, None)?;
            let ok = (|| { client.SetEventHandle(event)?; let c: IAudioCaptureClient = client.GetService()?; client.Start()?; Ok(c) })();
            match ok { Ok(capture) => Ok(Self { devices, id, client, capture, event, rate }), Err(e) => { let _ = CloseHandle(event); Err(e) } }
        }
    }
    unsafe fn listen(&self, stop: &AtomicBool, out: &Out) -> Result<()> {
        unsafe {
            let mut checked = Instant::now();
            while !stop.load(Ordering::Relaxed) {
                WaitForSingleObject(self.event, 100); // nada tocando: o Windows não avisa, e a página ouve silêncio
                while self.capture.GetNextPacketSize()? > 0 {
                    let (mut p, mut n, mut f) = (std::ptr::null_mut(), 0u32, 0u32);
                    self.capture.GetBuffer(&mut p, &mut n, &mut f, None, None)?;
                    let len = n as usize * 2;
                    let data = if f & AUDCLNT_BUFFERFLAGS_SILENT.0 as u32 != 0 || p.is_null() { vec![0.0; len] } else { std::slice::from_raw_parts(p.cast::<f32>(), len).to_vec() };
                    self.capture.ReleaseBuffer(n)?;
                    if len > 0 { out(Event::Block(Block { rate: self.rate, data })); }
                }
                // a pessoa trocou a saída padrão (fone, monitor): termina, e a página pede de novo
                if checked.elapsed() > Duration::from_secs(2) { checked = Instant::now(); if default_id(&self.devices)?.1 != self.id { return Ok(()); } }
            }
            Ok(())
        }
    }
}
