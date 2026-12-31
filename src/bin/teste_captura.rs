//! Manda os quadros da captura pela saída padrão (memória a memória, nada vai para o disco), para comparar com o original.
//! teste_captura <fps> <segundos>
use alado::{base::i18n::I18n, capture::screen::{Event, Screen}};
use std::{io::Write, path::Path, sync::{mpsc::channel, Arc, Mutex}, time::{Duration, Instant, SystemTime, UNIX_EPOCH}};
fn main() {
    let a: Vec<f64> = std::env::args().skip(1).filter_map(|v| v.parse().ok()).collect();
    let (tx, rx) = channel();
    let tx = Mutex::new(tx);
    let s = Screen::new(Arc::new(move |e| { let _ = tx.lock().unwrap().send(e); }));
    s.start(a[0], I18n::new(Path::new("ui/src/locales"), "pt-BR"));
    let (end, mut o) = (Instant::now() + Duration::from_secs_f64(a[1]), std::io::stdout().lock());
    while let Ok(e) = rx.recv_timeout(end.saturating_duration_since(Instant::now())) {
        match e {
            Event::Frame(f) => { let t = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_secs_f64() * 1000.0; let _ = o.write_all(&f.w.to_le_bytes()).and_then(|()| o.write_all(&f.h.to_le_bytes())).and_then(|()| o.write_all(&t.to_le_bytes())).and_then(|()| o.write_all(&f.data)); }
            Event::Started { w, h, screen } => eprintln!("ligada {w}x{h} de {}x{}", screen.0, screen.1),
            Event::Failed(e) => eprintln!("falhou: {e}"),
            Event::Died => eprintln!("caiu"),
        }
    }
}
