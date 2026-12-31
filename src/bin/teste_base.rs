//! Executa os casos de testes/base/node.cjs no código em Rust. uso: teste_base <pasta de trabalho> <locales>
use alado::base::{clock, files, i18n::I18n, js, library::{content_id, Library}, migrations as mig, starter::Starter, store::Store, transform::Transform};
use serde_json::{json, Map, Value};
use std::{fs, path::{Path, PathBuf}};
fn tree(d: &Path, b: &Path, o: &mut Map<String, Value>) {
    let mut v: Vec<PathBuf> = fs::read_dir(d).unwrap().map(|e| e.unwrap().path()).collect(); v.sort_by(|a, b| a.as_os_str().to_string_lossy().encode_utf16().cmp(b.as_os_str().to_string_lossy().encode_utf16()));
    for p in v { let r = p.strip_prefix(b).unwrap().to_string_lossy().into_owned(); if p.is_dir() { o.insert(r + "\\", 1.into()); tree(&p, b, o); } else { o.insert(r, files::read_text(&p).unwrap().into()); } }
}
fn dump(d: &Path) -> Value { let mut o = Map::new(); tree(d, d, &mut o); Value::Object(o) }
fn put(root: &Path, rel: &str, t: &str) { let p = root.join(rel); fs::create_dir_all(p.parent().unwrap()).unwrap(); fs::write(p, t).unwrap(); }
const NM: [&str; 9] = ["a.png", "B ç#%+.GIF", "v.mp4", "x.txt", "sem", "c.webp", "d^[x]{y}~.jpg", "dup.png", "pasta.png"];
fn body(n: &str) -> String { format!("conteudo {}", if n == "dup.png" { "a.png" } else { n }) }
fn seed(root: &Path) { for n in NM { if n == "pasta.png" { fs::create_dir_all(root.join("e").join(n)).unwrap(); } else { put(root, &format!("e/{n}"), &body(n)); } } put(root, "e/B.gif", "gif b"); }
fn save(s: &Store) { for _ in 0..40 { if s.save_now().is_ok() { return; } std::thread::sleep(std::time::Duration::from_millis(15)); } panic!("nao gravou"); }
fn run(c: &Value, root: &Path, locales: &Path) -> Value {
    for _ in 0..40 { if !root.exists() || fs::remove_dir_all(root).is_ok() { break; } std::thread::sleep(std::time::Duration::from_millis(15)); }
    fs::create_dir_all(root).unwrap();
    let d = root.join("d");
    let open = |t: Option<&str>| { fs::create_dir_all(&d).unwrap(); if let Some(t) = t { fs::write(d.join("config.json"), t).unwrap(); } Store::open(&d) };
    let st = |v: &Value| v.as_str().unwrap_or("").to_string();
    let e = |v: &Value| v.as_str().map_or(Value::Null, |p| root.join(p.replace('/', "\\")).to_string_lossy().into_owned().into());
    match c["k"].as_str().unwrap() {
        "json" => js::stringify(&serde_json::from_str(c["text"].as_str().unwrap()).unwrap(), c["ind"].as_u64().unwrap() as usize).into(),
        "store" => {
            let s = open(c["text"].as_str());
            let r: Vec<Value> = c["ops"].as_array().unwrap().iter().map(|o| { let p = o[0].as_str().unwrap(); s.set(p, o.get(1).cloned()); s.get(p).unwrap_or("undefined".into()) }).collect();
            save(&s); json!([r, dump(root)])
        }
        "mstore" => { let s = open(c["text"].as_str()); mig::wled_ids(&s); mig::cooler_rotation(&s); mig::screen_detail(&s); save(&s); dump(root) }
        "pastas" => {
            for (f, t) in c["files"].as_object().unwrap() { put(root, f, t.as_str().unwrap()); }
            let (doc, app) = (root.join("docs"), root.join("dados")); let data = app.join("Alado"); let x = mig::Dirs { documents: &doc, app_data: &app, data: &data };
            mig::from_rgb_studio(&x); mig::from_hydraflow(&x); dump(root)
        }
        "lib" => {
            seed(root); let mut l = Library::open(&d).unwrap(); let mut r = vec![];
            for o in c["ops"].as_array().unwrap() {
                let (a, b) = (st(&o[1]), st(&o[2]));
                let id = content_id(&root.join("e").join(&a)).unwrap_or_else(|_| "x".into());
                r.push(match o[0].as_str().unwrap() {
                    "add" => l.add(&o[1].as_array().unwrap().iter().map(|n| root.join("e").join(n.as_str().unwrap()).to_string_lossy().into_owned()).collect::<Vec<_>>(), &b, false).json(),
                    "touch" => l.touch(&id, &b).unwrap().into(), "crop" => l.set_crop(&id, &b, &o[3]).unwrap().into(), "rename" => l.rename(&id, &b).unwrap().into(),
                    "scope" => l.set_scope(&id, &b, o[3] == true).unwrap().into(), "remove" => l.remove(&id).unwrap().into(),
                    "list" => l.list(Some(a.as_str()).filter(|x| *x != "zz")), "bytes" => js::num(l.total_bytes(Some(&a))),
                    "reabrir" => { l = Library::open(&d).unwrap(); true.into() }
                    "some" => l.get(&id).map_or(0, |i| { let _ = fs::remove_file(l.file_of(i)); 1 }).into(),
                    _ => l.get(&id).map_or(Value::Null, |i| { let p = l.file_of(i).to_string_lossy().into_owned(); json!([l.by_path(&p.to_uppercase()).is_some(), l.is_inside(&p)]) }),
                });
            }
            json!([r, dump(&d)])
        }
        "midia" => {
            seed(root); let s = open(Some("{}")); let mut l = Library::open(&d).unwrap();
            for (k, src, f) in [("wallpaper", &c["w"], "file"), ("cooler", &c["c"], "image")] {
                let mut v = s.get(k).unwrap(); for (a, b) in src.as_object().unwrap() { v[a] = if a == f { e(b) } else if a == "list" { b.as_array().unwrap().iter().map(e).collect() } else { b.clone() }; } s.set(k, Some(v));
            }
            mig::media_to_library(&s, &mut l); save(&s); dump(&d)
        }
        "inicial" => {
            for (f, t) in [("wallpaper/a.png", "A"), ("wallpaper/v.mp4", "V"), ("wallpaper/z.txt", "Z"), ("cooler/g.gif", "G"), ("cooler/v.mp4", "V")] {
                put(root, &format!("i/{f}"), t); fs::File::options().write(true).open(root.join("i").join(f)).unwrap().set_modified(std::time::UNIX_EPOCH + std::time::Duration::from_millis(1_700_000_000_500)).unwrap();
            }
            put(root, "i/nomes.json", r#"{"wallpaper/a.png":"Anjo","cooler/g.gif":""}"#); put(root, "i/descricoes.json", r#"{"cooler/g.gif":"Desc"}"#);
            let s = open(Some("{}")); let mut l = Library::open(&d).unwrap();
            let m = Starter { dir: root.join("i"), thumb_dir: d.join("th"), store: s.clone(), delete_files: c["del"] == true, thumbnail: |_| Some(b"png".to_vec()) };
            let r: Vec<Value> = c["ops"].as_array().unwrap().iter().map(|o| { let (k, sc) = (st(&o[1]), st(&o[2])); match o[0].as_str().unwrap() {
                "list" => m.list(&l, &sc), "install" => m.install(&mut l, &k, &sc), "remove" => m.remove(&k, &sc).into(), "restore" => m.restore(&sc).into(),
                _ => match l.items.first().map(|i| st(&i["id"])) { Some(id) => l.remove(&id).unwrap().into(), None => 0.into() } } }).collect();
            save(&s); json!([r, dump(root)])
        }
        "i18n" => {
            let i = I18n::new(locales, c["lang"].as_str().unwrap()); let mut r = Map::new();
            for k in i.base.keys().map(String::as_str).chain(["nao.existe"]) { r.insert(k.into(), c["vars"].as_array().unwrap().iter().map(|v| Value::from(i.tv(k, v.as_object()))).collect()); }
            json!([i.lang, *i.dict, r])
        }
        "tr" => { let t = Transform::from(&c["v"]); let n = |i: usize| c["d"][i].as_f64().unwrap(); json!([t.json(), t.fit_to_cover(c["fit"].as_str().unwrap(), n(0), n(1), n(2), n(3)).json()]) }
        "nomes" => {
            let l: Vec<Value> = c["l"].as_array().unwrap().iter().map(|p| { let p = p.as_str().unwrap(); json!([files::file_url(Path::new(p)), files::ext_name(p), files::base_name(p), files::stem(p)]) }).collect();
            let q: Vec<bool> = c["pares"].as_array().unwrap().iter().map(|p| files::same_path(p[0].as_str().unwrap(), p[1].as_str().unwrap())).collect(); json!([l, q])
        }
        _ => unreachable!(),
    }
}
fn main() {
    let a: Vec<String> = std::env::args().collect(); let work = PathBuf::from(&a[1]); clock::fix(1_790_000_000_123);
    let cases: Value = serde_json::from_str(&files::read_text(&work.join("casos.json")).unwrap()).unwrap();
    let node = files::read_text(&work.join("node.txt")).unwrap(); let (mut ok, mut bad, mut skip) = (0, 0, 0);
    for ((i, c), n) in cases.as_array().unwrap().iter().enumerate().zip(node.split('\n')) {
        let go = || std::panic::catch_unwind(|| js::stringify(&run(c, &work.join("raiz"), Path::new(&a[2])), 0)).unwrap_or_default();
        let mut r = go();
        if r != n { r = go(); } // falha passageira do disco não conta; diferença de verdade se repete
        if n == "\"original falhou\"" { skip += 1; continue; }
        if r == n { ok += 1; continue; }
        bad += 1;
        if bad <= 6 { let p = r.bytes().zip(n.bytes()).position(|(x, y)| x != y).unwrap_or(r.len().min(n.len())); let w = |s: &str| String::from_utf8_lossy(&s.as_bytes()[p.saturating_sub(90)..(p + 70).min(s.len())]).into_owned(); println!("caso {i} {}\n  node {}\n  rust {}", c["k"], w(n), w(&r)); }
    }
    println!("iguais {ok}, diferentes {bad}, original falhou {skip}");
}
