//! Comportamentos que dependem de tempo ou de arquivo em uso.
use alado::base::{clock, files, log, store::Store};
use serde_json::json;
use std::{fs, os::windows::fs::OpenOptionsExt, path::PathBuf, thread::sleep, time::Duration};
fn dir(n: &str) -> PathBuf { let d = std::env::temp_dir().join(format!("alado-rust-{}-{n}", std::process::id())); fs::create_dir_all(&d).unwrap(); d }
fn ms(n: u64) { sleep(Duration::from_millis(n)) }

#[test]
fn grava_uma_vez_400_ms_depois_da_ultima_mudanca() {
    let d = dir("atraso"); let s = Store::open(&d); let f = d.join("config.json");
    s.set("ui.theme", Some("branco".into())); ms(250); s.set("a", Some(json!(1))); ms(250);
    assert!(!f.exists(), "a segunda mudança recomeça a contagem");
    ms(500);
    let v = files::read_json(&f, json!(null)); assert_eq!(v["ui"]["theme"], "branco"); assert_eq!(v["a"], 1);
    fs::remove_dir_all(d).unwrap();
}
#[test]
fn arquivo_em_uso_ao_abrir_espera_e_le() {
    let d = dir("uso"); let f = d.join("config.json"); fs::write(&f, r#"{"globalBrightness":42}"#).unwrap();
    let h = fs::OpenOptions::new().read(true).write(true).share_mode(0).open(&f).unwrap();
    let t = std::thread::spawn(move || { ms(600); drop(h); });
    let s = Store::open(&d); t.join().unwrap();
    assert_eq!(s.get("globalBrightness"), Some(json!(42))); assert!(!d.join("config.json.corrompido").exists());
    fs::remove_dir_all(d).unwrap();
}
#[test]
fn gravacao_que_falha_e_tentada_de_novo() {
    let d = dir("falha"); let s = Store::open(&d); let f = d.join("config.json"); s.save_now().unwrap();
    let h = fs::OpenOptions::new().read(true).share_mode(1).open(&f).unwrap();
    s.set("b", Some(json!(7))); ms(900);
    assert_eq!(files::read_json(&f, json!(null)).get("b"), None); drop(h); ms(5600);
    assert_eq!(files::read_json(&f, json!(null))["b"], 7); assert_eq!(s.get("b"), Some(json!(7)));
    fs::remove_dir_all(d).unwrap();
}
#[test]
fn log_troca_de_arquivo_em_512_kb() {
    let d = dir("log"); log::start(&d); let l = "x".repeat(1000);
    for _ in 0..1200 { log::write("log", &l); }
    let n = |p: &str| fs::metadata(d.join("logs").join(p)).unwrap().len();
    assert!(n("alado.log.1") > 512 * 1024 && n("alado.log.1") < 514 * 1024); assert!(n("alado.log") < 514 * 1024);
    fs::remove_dir_all(d).unwrap();
}
#[test]
fn datas() { assert_eq!(clock::iso(0), "1970-01-01T00:00:00.000Z"); assert_eq!(clock::iso(1_709_164_799_999), "2024-02-28T23:59:59.999Z"); assert_eq!(clock::iso(1_709_164_800_000), "2024-02-29T00:00:00.000Z"); assert_eq!(clock::iso(1_797_795_446_486), "2026-12-20T19:37:26.486Z"); }
#[test]
fn copia_dos_dados_do_original_nao_o_altera() {
    use alado::base::{js, library::Library, migrations::{from_original, Dirs}};
    let r = dir("copia"); let (doc, app) = (r.join("Documentos"), r.join("Roaming")); let (old, data) = (app.join("Alado"), app.join("Alado Rust"));
    fs::create_dir_all(doc.join("Alado/Effects")).unwrap(); fs::create_dir_all(old.join("biblioteca/miniaturas")).unwrap();
    fs::write(doc.join("Alado/Effects/Meu.html"), "efeito").unwrap(); fs::write(old.join("biblioteca/abc.gif"), "gif").unwrap();
    fs::write(old.join("biblioteca/biblioteca.json"), r#"[{"id":"abc","ext":".gif","name":"G","scopes":["cooler"]}]"#).unwrap();
    let cfg = js::stringify(&json!({ "ram": { "enabled": true }, "cooler": { "image": old.join("biblioteca\\abc.gif") }, "effectFolders": [doc.join("Alado\\Effects")] }), 1);
    fs::write(old.join("config.json"), &cfg).unwrap();
    let d = Dirs { documents: &doc, app_data: &app, data: &data };
    from_original(&d, "Alado Rust");
    let s = Store::open(&data);
    assert_eq!(s.text("cooler.image"), data.join("biblioteca\\abc.gif").to_string_lossy()); assert!(s.flag("ram.enabled"));
    assert_eq!(s.get("effectFolders"), Some(json!([doc.join("Alado Rust\\Effects")])));
    assert_eq!(fs::read_to_string(doc.join("Alado Rust/Effects/Meu.html")).unwrap(), "efeito"); assert_eq!(Library::open(&data).unwrap().items.len(), 1);
    // segunda abertura: não copia por cima do que mudou aqui; o original segue intacto
    s.set("globalBrightness", Some(json!(9))); s.save_now().unwrap(); from_original(&d, "Alado Rust");
    assert_eq!(Store::open(&data).get("globalBrightness"), Some(json!(9))); assert_eq!(fs::read_to_string(old.join("config.json")).unwrap(), cfg);
    assert_eq!(fs::read_dir(&old).unwrap().count(), 2);
    fs::remove_dir_all(r).unwrap();
}

/// testes/url.json: respostas de `new URL(relativo, base).href` do Node.
#[test]
fn enderecos_como_new_url() {
    let v: Vec<(String, String, Option<String>)> = serde_json::from_str::<serde_json::Value>(include_str!("../testes/url.json")).unwrap().as_array().unwrap().iter().map(|c| (c[0].as_str().unwrap().into(), c[1].as_str().unwrap().into(), c[2].as_str().map(String::from))).collect();
    let bad: Vec<_> = v.iter().map(|(b, r, w)| (b, r, w, alado::base::url::join(b, r).ok())).filter(|c| *c.2 != c.3).collect();
    assert!(bad.is_empty(), "{} de {}: {bad:#?}", bad.len(), v.len());
}

/// testes/quadro.json: o texto que a ponte da página manda e o quadro que ele representa (testes/janela/quadro.mjs).
#[test]
fn quadro_de_cores_da_pagina() {
    let v: serde_json::Value = serde_json::from_str(include_str!("../testes/quadro.json")).unwrap();
    for c in v.as_array().unwrap() {
        let text: Vec<u16> = c["texto"].as_array().unwrap().iter().map(|x| x.as_u64().unwrap() as u16).collect();
        let f = alado::app::window::frames(&text).expect("quadro");
        let got: serde_json::Value = f.iter().map(|(id, f)| serde_json::json!([id, f.device.as_ref().map(|g| serde_json::json!([g.w, g.h, g.data])),
            f.subs.iter().map(|(n, g)| serde_json::json!([n, g.w, g.h, g.data])).collect::<Vec<_>>(), f.channels.iter().map(|(n, d)| serde_json::json!([n, d])).collect::<Vec<_>>()])).collect();
        assert_eq!(got, c["quadro"]);
        let cut = text.len() - 1;
        if text.len() > 3 { assert!(alado::app::window::frames(&text[..cut]).is_none(), "quadro cortado não pode passar"); }
    }
    assert!(alado::app::window::frames(&"[1,\"store:get\",[]]".encode_utf16().collect::<Vec<_>>()).is_none());
}

/// testes/giro.json: a imagem de pé feita pelo original (testes/ambiente/giro.cjs), com e sem enchimento nas linhas.
#[test]
fn monitor_girado() {
    let v: serde_json::Value = serde_json::from_str(include_str!("../testes/giro.json")).unwrap();
    let bytes = |v: &serde_json::Value| v.as_array().unwrap().iter().map(|x| x.as_u64().unwrap() as u8).collect::<Vec<_>>();
    for c in v.as_array().unwrap() {
        let (w, h, src, want) = (c["w"].as_u64().unwrap() as usize, c["h"].as_u64().unwrap() as usize, bytes(&c["bgra"]), bytes(&c["rgba"]));
        for pad in [0, 12] {
            let wide: Vec<u8> = src.chunks(w * 4).flat_map(|l| l.iter().copied().chain(std::iter::repeat_n(9, pad))).collect();
            let r = alado::capture::screen::upright(&wide[..wide.len() - pad], w * 4 + pad, w, h, c["turn"].as_u64().unwrap() as u32);
            assert_eq!((u64::from(r.w), u64::from(r.h)), (c["rw"].as_u64().unwrap(), c["rh"].as_u64().unwrap()));
            assert!(r.data == want, "giro {} de {w}x{h}", c["turn"]);
        }
    }
}
