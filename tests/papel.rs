//! Papel de parede: os mesmos casos de test/videoFit.test.js e test/wallpaperCover.test.js do app original.
use alado::wallpaper::{desktop::{coverage, Info, Mode}, fit::{probe_mp4, target_size, Ask, VideoFit}};
use std::{fs, path::{Path, PathBuf}};
use windows::Win32::Foundation::RECT;

const D: [(f64, f64); 1] = [(1920.0, 1080.0)];
#[test]
fn tamanho_do_video() {
    assert_eq!(target_size(3840, 2160, &D, "cover", 1.0), Some((1920, 1080)));
    assert_eq!(target_size(1920, 1080, &D, "cover", 1.0), None);
    assert_eq!(target_size(2200, 1238, &D, "cover", 1.0), None); // ganho menor que 1,5×
    assert_eq!(target_size(3840, 2160, &[(3840.0, 2160.0)], "cover", 1.0), None);
    assert_eq!(target_size(3840, 2160, &[(1280.0, 720.0), D[0]], "cover", 1.0), Some((1920, 1080)));
    assert_eq!(target_size(3840, 2160, &D, "cover", 2.0), None);
    assert_eq!(target_size(4000, 1000, &D, "contain", 1.0), Some((1920, 480)));
    let o = target_size(3841, 2161, &[(1280.0, 720.0)], "cover", 1.0).unwrap();
    assert_eq!((o.0 % 2, o.1 % 2), (0, 0));
}
#[test]
fn escolha_da_copia() {
    let dir = std::env::temp_dir().join(format!("alado-papel-{}", std::process::id()));
    let Some(v) = std::env::var_os("ALADO_VIDEO_4K").map(PathBuf::from) else { return eprintln!("sem ALADO_VIDEO_4K") };
    fs::create_dir_all(dir.join("otimizados")).unwrap();
    let vf = VideoFit::new(&dir, "nada.ps1".into());
    let ask = |id, file| Ask { id, file, screens: &D, fit: "cover", zoom: 1.0 };
    let p = probe_mp4(&v).unwrap();
    assert_eq!((p.width, p.height), (3840, 2160));
    assert!(vf.pick(&ask(Some("g"), Path::new("x.gif"))).1.is_none());
    assert!(vf.pick(&ask(None, &v)).1.is_none());
    let (f, pend) = vf.pick(&ask(Some("abc"), &v));
    let copy = dir.join("otimizados").join("abc-1920x1080.mp4");
    assert_eq!((f, pend.map(|p| p.copy)), (v.clone(), Some(copy.clone())));
    assert_eq!(vf.state(&ask(Some("abc"), &v), &v), Some("pending"));
    fs::write(&copy, "").unwrap();
    assert_eq!(vf.pick(&ask(Some("abc"), &v)).0, copy);
    assert_eq!((vf.state(&ask(Some("abc"), &v), &v), vf.state(&ask(Some("abc"), &v), &copy), vf.state(&ask(Some("g"), Path::new("x.gif")), &v)), (Some("ready"), Some("in-use"), None));
    for n in ["parcial-abc.mp4", "zzz-1280x720.mp4"] { fs::write(dir.join("otimizados").join(n), "").unwrap(); }
    vf.tidy(&["abc".into()]);
    assert_eq!(fs::read_dir(dir.join("otimizados")).unwrap().flatten().map(|f| f.file_name()).collect::<Vec<_>>(), ["abc-1920x1080.mp4"]);
    vf.remove_copies("abc");
    assert!(!copy.exists());
    // falhou (o codificador não existe aqui): não tenta de novo nesta abertura
    let (tx, rx) = std::sync::mpsc::channel();
    vf.make(vf.pick(&ask(Some("abc"), &v)).1.unwrap(), || true, move |r| tx.send(r).unwrap());
    assert_eq!(rx.recv().unwrap(), None);
    assert_eq!((vf.state(&ask(Some("abc"), &v), &v), vf.pick(&ask(Some("abc"), &v)).1.is_none()), (Some("failed"), true));
    let _ = fs::remove_dir_all(dir);
}
#[test]
fn monitores_escondidos() {
    let r = |left, top, right, bottom| RECT { left, top, right, bottom };
    let m = [r(0, 0, 1920, 1080), r(1920, 0, 3840, 1080)];
    let w = |rect, framed, zoomed| Info { rect, framed, zoomed };
    for mode in [Mode::Fullscreen, Mode::Covered] {
        assert_eq!(coverage(&w(m[1], false, false), &m, mode, false), [1]);
        assert!(coverage(&w(r(300, 200, 1100, 800), true, false), &m, mode, false).is_empty());
    }
    let max = w(r(-8, -8, 1928, 1040), true, true);
    assert_eq!(coverage(&max, &m, Mode::Covered, false), [0]);
    assert!(coverage(&max, &m, Mode::Fullscreen, false).is_empty());
    assert_eq!(coverage(&w(r(100, 100, 900, 700), true, false), &m, Mode::Fullscreen, true), [0]);
}
