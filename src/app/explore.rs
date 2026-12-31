//! Descobrir: efeitos para instalar. O pacote de extras que vem com o app, os que a pessoa trouxe de um arquivo e as fontes
//! online (index.json em https). As funções podem esperar a internet: chamar fora da thread principal.
use super::effects::{file_of, find_ci, find_image, is_html, parse, remove_file, sha1_hex, IMAGE_EXTS};
use crate::base::{clock, files, http, i18n::I18n, js, url};
use serde_json::{json, Map, Value};
use std::{cmp::Ordering, collections::HashMap, fs, io, path::{Path, PathBuf}, sync::{Arc, Mutex, MutexGuard}, time::{Duration, Instant}};
use windows::{core::HSTRING, Win32::Globalization::{NormalizationD, NormalizeString}};

const EXTRAS: &str = "extras"; // chave do pacote de extras (estável entre instalações; o caminho muda)
const LOCAL: &str = "local"; // efeitos importados de um arquivo ou desinstalados
const MAX_HTML: usize = 2 << 20;
const MAX_IMG: usize = 4 << 20;

fn cmp_version(a: &str, b: &str) -> Ordering {
    let p = |s: &str| s.split('.').map(|x| { let t = x.trim_start(); let n = t.find(|c: char| !c.is_ascii_digit()).unwrap_or(t.len()); t[..n].parse::<u64>().unwrap_or(0) }).collect::<Vec<_>>();
    let (a, b) = (p(a), p(b));
    (0..a.len().max(b.len())).map(|i| a.get(i).unwrap_or(&0).cmp(b.get(i).unwrap_or(&0))).find(|o| o.is_ne()).unwrap_or(Ordering::Equal)
}
/// Nome de arquivo: sem acentos nem símbolos, até 60 caracteres.
fn slug(s: &str) -> String {
    let h = HSTRING::from(if s.is_empty() { "efeito" } else { s });
    let mut b = vec![0u16; h.len() * 4 + 16];
    let n = unsafe { NormalizeString(NormalizationD, &h, Some(&mut b)) };
    let t = if n > 0 { String::from_utf16_lossy(&b[..n as usize]) } else { h.to_string() };
    let keep: String = t.chars().filter(|c| c.is_ascii_alphanumeric() || "_- ".contains(*c)).collect();
    let r: String = keep.trim().chars().take(60).collect();
    if r.is_empty() { "efeito".into() } else { r }
}
fn text_hash(b: &[u8]) -> String { sha1_hex(String::from_utf8_lossy(b).replace("\r\n", "\n").as_bytes()) }
fn free_name(dir: &Path, base: &str) -> PathBuf {
    let mut f = dir.join(format!("{base}.html"));
    let mut n = 2;
    while f.exists() { f = dir.join(format!("{base} ({n}).html")); n += 1; }
    f
}
/// Texto de um campo do índice: vazio, zero ou ausente vira o padrão.
fn text(e: &Value, k: &str, or: &str) -> String { e.get(k).filter(|v| js::truthy(Some(v))).map_or(or.into(), js::to_str) }
fn html_names(dir: &Path) -> io::Result<Vec<String>> { Ok(fs::read_dir(dir)?.flatten().map(|e| e.file_name().to_string_lossy().into_owned()).filter(|n| is_html(n)).collect()) }
fn hold<T>(m: &Mutex<T>) -> MutexGuard<'_, T> { m.lock().unwrap_or_else(|e| e.into_inner()) }

#[derive(Clone)]
struct Item { name: String, src: String, image: Option<String>, version: String, local: bool, bundled: bool }
struct Remote { index: Option<Value>, ok: bool, offline: bool, error: Option<String> }
/// O que o Descobrir pergunta à biblioteca: id do efeito de um arquivo e miniatura já feita.
pub trait Known { fn effect_id(&self, file: &str) -> Option<String>; fn thumb(&self, id: &str) -> Option<String>; }

pub struct Explore {
    i18n: Mutex<I18n>, index: PathBuf, cache_dir: PathBuf, local_dir: PathBuf, installed_file: PathBuf, removed_file: PathBuf, delete_bundled: bool,
    items: Mutex<HashMap<String, Item>>, cache: Mutex<HashMap<String, (Instant, Value)>>, registry: Mutex<()>, queue: Mutex<()>,
}
impl Explore {
    /// `delete_bundled`: só no app instalado; no desenvolvimento a pasta do pacote é o próprio projeto.
    pub fn new(data: &Path, bundled: &Path, delete_bundled: bool, i18n: I18n) -> io::Result<Self> {
        let e = Self { i18n: Mutex::new(i18n), index: bundled.join("index.json"), cache_dir: data.join("explore-cache"), local_dir: data.join("efeitos-recebidos"),
            installed_file: data.join("explore-installed.json"), removed_file: data.join("explore-removidos.json"), delete_bundled, items: Mutex::default(), cache: Mutex::default(), registry: Mutex::default(), queue: Mutex::default() };
        fs::create_dir_all(&e.cache_dir)?;
        fs::create_dir_all(&e.local_dir)?;
        Ok(e)
    }
    pub fn set_language(&self, i: I18n) { *hold(&self.i18n) = i; }
    fn t(&self, k: &str) -> String { hold(&self.i18n).t(k) }

    /// Guarda efeitos (e a capa) entre os recebidos. O mesmo conteúdo importado de novo é ignorado.
    pub fn keep_local(&self, list: &[String]) -> io::Result<Vec<String>> {
        let mut fresh = vec![];
        for f in list {
            let html = files::read_text(Path::new(f))?;
            let mut same = false;
            for n in html_names(&self.local_dir)? { same |= files::read_text(&self.local_dir.join(n))? == html; }
            if !same { fresh.push(f); }
        }
        fresh.into_iter().map(|f| {
            let dest = free_name(&self.local_dir, &files::stem(f));
            fs::copy(f, &dest)?;
            if let Some(img) = find_image(Path::new(f), None) { fs::copy(&img, dest.with_extension("").as_os_str().to_string_lossy().into_owned() + &files::ext_name(&img.to_string_lossy()).to_lowercase())?; }
            Ok(dest.to_string_lossy().into_owned())
        }).collect()
    }
    fn installed(&self) -> Map<String, Value> { match files::read_json(&self.installed_file, json!({})) { Value::Object(m) => m, _ => Map::new() } }
    fn save_installed(&self, m: Map<String, Value>) -> io::Result<()> { files::write_json(&self.installed_file, &Value::Object(m), 1) }
    fn file<'a>(v: &'a Value) -> &'a str { v["file"].as_str().unwrap_or("") }
    /// O arquivo veio do Descobrir? Se não veio, desinstalar o guarda entre os recebidos.
    pub fn tracks(&self, file: &str) -> bool { self.installed().values().any(|v| files::same_path(Self::file(v), file)) }
    pub fn forget_file(&self, file: &str) -> io::Result<()> {
        let _g = hold(&self.registry);
        let mut m = self.installed();
        m.retain(|_, v| !files::same_path(Self::file(v), file));
        self.save_installed(m)
    }
    fn delete_local(&self, key: &str, it: &Item) -> io::Result<bool> {
        let Some(file) = file_of(&it.src) else { return Ok(false) };
        let img = find_image(&file, None);
        remove_file(&file)?;
        if let Some(i) = img { remove_file(&i)?; }
        let _g = hold(&self.registry);
        let mut m = self.installed();
        if m.shift_remove(key).is_some() { self.save_installed(m)?; }
        Ok(true)
    }
    fn removed(&self) -> Vec<Value> { match files::read_json(&self.removed_file, json!([])) { Value::Array(a) => a, _ => vec![] } }
    /// "Remover do app": recebido é apagado; do pacote, o arquivo sai e a chave fica guardada, para seguir fora depois de uma
    /// atualização; de fonte online, só a chave.
    pub fn remove_from_app(&self, key: &str) -> io::Result<bool> {
        let Some(it) = hold(&self.items).get(key).cloned() else { return Ok(false) };
        if js::truthy(self.installed().get(key)) { return Ok(false); }
        if it.local { return self.delete_local(key, &it); }
        let mut list = self.removed();
        if !list.iter().any(|k| k == key) { list.push(key.into()); files::write_json(&self.removed_file, &Value::Array(list), 1)?; }
        if it.bundled && self.delete_bundled { for f in [Some(&it.src), it.image.as_ref()].into_iter().flatten().filter_map(|u| file_of(u)) { let _ = remove_file(&f); } } // pasta protegida: fica só escondido
        Ok(true)
    }
    pub fn restore_removed(&self) -> io::Result<usize> { let n = self.removed().len(); remove_file(&self.removed_file)?; Ok(n) }

    fn bundled(&self) -> Result<Option<Value>, String> {
        if !self.index.exists() { return Ok(None); }
        files::read_text(&self.index).map_err(|e| e.to_string()).and_then(|t| serde_json::from_str(&t).map_err(|e| e.to_string())).map(Some)
    }
    fn base(&self) -> &Path { self.index.parent().unwrap_or(Path::new("")) }
    /// Dados do app sem registro do Descobrir, mas com efeitos baixados antes em Documentos: os idênticos a um do pacote voltam
    /// para o Descobrir; os próprios ou alterados ficam. Roda uma vez.
    pub fn release_leftovers(&self, user_dir: &Path) -> Result<Vec<PathBuf>, String> {
        if self.installed_file.exists() { return Ok(vec![]); }
        let mut gone = vec![];
        if let Some(idx) = self.bundled()?.filter(|_| user_dir.exists()) {
            let empty = vec![];
            let read = |e: &Value, k: &str| e[k].as_str().filter(|s| !s.is_empty()).and_then(|f| fs::read(self.base().join(f)).ok());
            let known: Vec<_> = idx["effects"].as_array().unwrap_or(&empty).iter().filter_map(|e| Some((read(e, "file")?, e["replaces"].as_array().cloned().unwrap_or_default(), read(e, "image")))).collect();
            for name in html_names(user_dir).map_err(|e| e.to_string())? {
                let file = user_dir.join(name);
                let Ok(html) = fs::read(&file) else { continue };
                let Some(m) = known.iter().find(|b| b.0 == html || b.1.iter().any(|h| *h == text_hash(&html).as_str())) else { continue };
                let img = find_image(&file, None);
                remove_file(&file).map_err(|e| e.to_string())?;
                if let (Some(i), Some(theirs)) = (img, &m.2) { if fs::read(&i).ok().as_ref() == Some(theirs) { remove_file(&i).map_err(|e| e.to_string())?; } }
                gone.push(file);
            }
        }
        self.save_installed(Map::new()).map_err(|e| e.to_string())?;
        Ok(gone)
    }
    /// Instalados do pacote que vem com o app: (arquivo, id no pacote).
    pub fn installed_extras(&self) -> Vec<(String, String)> { self.installed().iter().filter_map(|(k, v)| Some((Self::file(v).to_string(), k.strip_prefix("extras::")?.to_string()))).collect() }
    /// Efeito do pacote corrigido numa versão nova: a cópia instalada é trocada, desde que idêntica a uma já publicada.
    pub fn refresh_extras(&self) -> Result<Vec<PathBuf>, String> {
        if !self.index.exists() { return Ok(vec![]); }
        let _g = hold(&self.registry);
        let (mut inst, mut done) = (self.installed(), vec![]);
        for e in files::read_json(&self.index, json!({}))["effects"].as_array().into_iter().flatten() {
            let (Some(old), Some(cur)) = (e["replaces"].as_array(), inst.get_mut(&format!("{EXTRAS}::{}", js::to_str(&e["id"])))) else { continue };
            if cmp_version(e["version"].as_str().unwrap_or("0"), cur["version"].as_str().unwrap_or("0")).is_le() { continue; }
            let file = PathBuf::from(Self::file(cur));
            let r = fs::read(&file).and_then(|b| if old.iter().any(|h| *h == text_hash(&b).as_str()) { fs::copy(self.base().join(e["file"].as_str().unwrap_or("")), &file).map(|_| true) } else { Ok(false) });
            match r { Ok(true) => { cur["version"] = e["version"].clone(); done.push(file); } Ok(false) => {} Err(x) => crate::warn!("Efeito do pacote não atualizado {} {x}", js::to_str(&e["id"])) } // apagado à mão, pasta protegida
        }
        if !done.is_empty() { self.save_installed(inst).map_err(|e| e.to_string())?; }
        Ok(done)
    }

    fn fetch(&self, u: &str, max: usize, timeout: Duration) -> Result<Vec<u8>, String> {
        if u.starts_with("file:") { return file_of(u).ok_or("Invalid URL".to_string()).and_then(|f| fs::read(f).map_err(|e| e.to_string())); }
        let r = http::get(u, None, max, timeout)?;
        if !r.ok() { return Err(format!("HTTP {}", r.status)); }
        if r.length.is_some_and(|n| n > max as u64) || r.body.len() > max { return Err(self.t("explore.tooBig")); }
        Ok(r.body)
    }
    pub fn fetch_index(&self, u: &str) -> Result<Value, String> {
        let b = self.fetch(u, MAX_HTML, Duration::from_secs(8))?; // a aba Descobrir espera por esta resposta
        let v: Value = serde_json::from_str(&String::from_utf8_lossy(&b)).map_err(|e| e.to_string())?;
        if v["effects"].is_array() { Ok(v) } else { Err(self.t("explore.badIndex")) }
    }
    fn load_remote(&self, u: &str, refresh: bool) -> Remote {
        if let Some((at, v)) = hold(&self.cache).get(u) { if !refresh && at.elapsed() < Duration::from_secs(1800) { return Remote { index: Some(v.clone()), ok: true, offline: false, error: None }; } }
        let saved = self.cache_dir.join(sha1_hex(u.as_bytes()) + ".json");
        match self.fetch_index(u).and_then(|v| { hold(&self.cache).insert(u.into(), (Instant::now(), v.clone())); fs::write(&saved, js::stringify(&v, 0)).map_err(|e| e.to_string()).map(|()| v) }) {
            Ok(v) => Remote { index: Some(v), ok: true, offline: false, error: None },
            Err(e) => { let old: Option<Value> = files::read_text(&saved).ok().and_then(|t| serde_json::from_str(&t).ok()); Remote { ok: old.is_some(), offline: old.is_some(), index: old, error: Some(e) } }
        }
    }

    /// Tudo o que dá para instalar, de todas as fontes.
    pub fn list(&self, sources: &[String], refresh: bool, known: &dyn Known) -> io::Result<Value> {
        let (inst, removed) = (self.installed(), self.removed());
        let mut gone: Vec<&Value> = vec![]; for r in &removed { if !gone.contains(&r) { gone.push(r); } }
        let (mut items, mut out) = (HashMap::new(), vec![]);
        let mut add = |src_url: &str, src_name: &str, e: &Value, src_key: &str| -> Result<(), String> {
            if !["id", "file", "name"].iter().all(|k| js::truthy(e.get(*k))) { return Ok(()); }
            let id = js::to_str(&e["id"]);
            let key = format!("{src_key}::{id}");
            let i = inst.get(&key).filter(|v| js::truthy(Some(v)));
            if i.is_none() && gone.iter().any(|k| **k == key.as_str()) { return Ok(()); }
            let image = e.get("image").filter(|v| js::truthy(Some(v))).map(|v| url::join(src_url, &js::to_str(v))).transpose()?;
            let src = url::join(src_url, &js::to_str(&e["file"]))?;
            let it = Item { name: js::to_str(&e["name"]), src, image, version: text(e, "version", "1.0.0"), local: src_key == LOCAL, bundled: src_key == EXTRAS };
            let thumb_id = format!("explore:{key}:{}", it.version);
            let installed = i.is_some_and(|v| Path::new(Self::file(v)).exists());
            let have = i.and_then(|v| v["version"].as_str()).filter(|s| !s.is_empty());
            out.push(json!({
                "key": key, "source": src_name, "id": id, "name": it.name, "publisher": text(e, "publisher", &self.t("explore.unknownPublisher")), "description": text(e, "description", ""),
                "category": text(e, "category", ""), "tags": e["tags"].as_array().map(|a| a.iter().map(js::to_str).collect::<Vec<_>>()).unwrap_or_default(), "version": it.version,
                "updated": e.get("updated").filter(|v| js::truthy(Some(v))).cloned().unwrap_or("".into()), "image": it.image, "bundled": it.bundled, "local": it.local, "thumbId": thumb_id,
                "thumb": if it.image.is_some() { None } else { known.thumb(&thumb_id) }, "installed": installed, "installedVersion": have,
                "updateAvailable": installed && cmp_version(&it.version, have.unwrap_or("0")).is_gt(), "effectId": i.filter(|_| installed).and_then(|v| known.effect_id(Self::file(v)))
            }));
            items.insert(key, it);
            Ok(())
        };
        match self.bundled() {
            Ok(Some(idx)) => {
                let (u, name) = (files::file_url(&self.index), text(&idx, "name", "Alado"));
                // arquivo apagado sem a chave na lista de removidos: não aparece quebrado
                for e in idx["effects"].as_array().into_iter().flatten() { if e["file"].as_str().is_some_and(|f| !f.is_empty() && self.base().join(f).exists()) { if let Err(x) = add(&u, &name, e, EXTRAS) { crate::error!("Efeitos extras: {x}"); break; } } }
            }
            Ok(None) => {}
            Err(e) => crate::error!("Efeitos extras: {e}"),
        }
        // recebidos: o próprio arquivo diz nome, autor e descrição
        let local = self.t("explore.localSource");
        for name in html_names(&self.local_dir)? {
            let file = self.local_dir.join(&name);
            let r = files::read_text(&file).map_err(|e| e.to_string()).and_then(|h| {
                let (m, img) = (parse(&h), find_image(&file, None).and_then(|i| i.file_name().map(|n| n.to_string_lossy().into_owned())));
                add(&files::file_url(&file), &local, &json!({ "id": name, "file": name, "name": if m.title.is_empty() { files::stem(&name) } else { m.title }, "publisher": m.publisher, "description": m.description, "image": img }), LOCAL)
            });
            if let Err(e) = r { crate::warn!("Efeito recebido inválido {name} {e}"); }
        }
        let found: Vec<Remote> = std::thread::scope(|s| sources.iter().map(|u| s.spawn(move || self.load_remote(u, refresh))).collect::<Vec<_>>().into_iter().map(|h| h.join().unwrap_or(Remote { index: None, ok: false, offline: false, error: Some("erro".into()) })).collect());
        let mut list = vec![];
        for (u, r) in sources.iter().zip(found) {
            let name = r.index.as_ref().map_or(u.clone(), |i| text(i, "name", u));
            let effects = r.index.as_ref().and_then(|i| i["effects"].as_array()).cloned().unwrap_or_default();
            let mut s = json!({ "url": u, "name": name, "ok": r.ok, "offline": r.offline });
            if let Some(e) = r.error { s["error"] = e.into(); }
            s["count"] = effects.len().into();
            list.push(s);
            for e in &effects { if let Err(x) = add(u, &name, e, u) { crate::warn!("Item inválido na fonte {u} {x}"); } } // endereço malformado
        }
        *hold(&self.items) = items; // trocado só no fim: uma instalação em andamento continua achando o item durante a busca
        Ok(json!({ "sources": list, "items": out, "removed": gone.len() }))
    }

    fn read_html(&self, key: &str) -> Result<String, String> {
        let it = hold(&self.items).get(key).cloned().ok_or_else(|| self.t("explore.notFound"))?;
        Ok(String::from_utf8_lossy(&self.fetch(&it.src, MAX_HTML, Duration::from_secs(30))?).into_owned())
    }
    /// HTML para a prévia, valores padrão dos ajustes e dados para a janela de informações.
    pub fn read(&self, key: &str) -> Result<Value, String> {
        let html = self.read_html(key)?;
        let props = parse(&html).properties;
        let info = json!({ "size": html.len(), "properties": props.iter().map(|p| json!({ "property": p["property"], "label": p["label"], "type": p["type"] })).collect::<Vec<_>>() });
        let params: Map<String, Value> = props.iter().map(|p| (p["property"].as_str().unwrap_or("").to_string(), p["default"].clone())).collect();
        Ok(json!({ "html": html, "params": params, "info": info }))
    }
    /// Uma instalação por vez: cada uma escolhe um nome de arquivo livre. Devolve o arquivo.
    pub fn install(&self, key: &str, dir: &Path) -> Result<PathBuf, String> {
        let _one = hold(&self.queue);
        let it = hold(&self.items).get(key).cloned().ok_or_else(|| self.t("explore.notFound"))?;
        let html = self.read_html(key)?;
        if find_ci(&html, "<canvas", 0).is_none() { return Err(self.t("explore.notEffect")); }
        let file = self.installed().get(key).map(|v| PathBuf::from(Self::file(v))).filter(|f| f.exists()).unwrap_or_else(|| free_name(dir, &slug(&it.name)));
        fs::write(&file, html).map_err(|e| e.to_string())?;
        if let Some(img) = &it.image {
            let ext = Some(files::ext_name(&url::path_name(img)).to_lowercase()).filter(|e| !e.is_empty()).unwrap_or(".png".into());
            if IMAGE_EXTS.contains(&ext.as_str()) {
                let name = file.to_string_lossy().into_owned();
                let base = if name.to_lowercase().ends_with(".html") { &name[..name.len() - 5] } else { &name };
                if let Ok(b) = self.fetch(img, MAX_IMG, Duration::from_secs(30)) { let _ = fs::write(format!("{base}{ext}"), b); }
            }
        }
        let _g = hold(&self.registry);
        let mut inst = self.installed();
        inst.insert(key.into(), json!({ "file": file.to_string_lossy(), "version": it.version, "installedAt": clock::iso(clock::now_ms()) }));
        self.save_installed(inst).map_err(|e| e.to_string())?;
        Ok(file)
    }
}
pub type Shared = Arc<Explore>;
