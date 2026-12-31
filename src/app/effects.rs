//! Catálogo de efeitos: arquivos .html com <canvas> e parâmetros declarados em <meta property=...>.
use crate::base::{b64, files, js, url};
use serde_json::{json, Map, Value};
use sha1::{Digest, Sha1};
use std::{collections::HashMap, fs, path::{Path, PathBuf}, time::UNIX_EPOCH};

pub const IMAGE_EXTS: [&str; 5] = [".png", ".jpg", ".jpeg", ".gif", ".webp"];
pub fn sha1_hex(b: &[u8]) -> String { Sha1::digest(b).iter().map(|x| format!("{x:02x}")).collect() }
fn space(c: char) -> bool { c.is_whitespace() || c == '\u{feff}' }
pub fn trim(s: &str) -> &str { s.trim_matches(space) }
/// Posição de `what` (minúsculo, ASCII) a partir de `from`, sem diferenciar maiúsculas.
pub fn find_ci(s: &str, what: &str, from: usize) -> Option<usize> {
    let (b, w) = (s.as_bytes(), what.as_bytes());
    (from..(b.len() + 1).saturating_sub(w.len())).find(|&i| b[i..i + w.len()].eq_ignore_ascii_case(w))
}
fn word(b: u8) -> bool { b.is_ascii_alphanumeric() || b == b'_' }
pub fn is_html(name: &str) -> bool { let n = name.to_lowercase(); n.ends_with(".html") || n.ends_with(".htm") }

/// `\bnome\s*=\s*("..."|'...')`
fn attr<'a>(tag: &'a str, name: &str) -> Option<&'a str> {
    let mut from = 0;
    while let Some(i) = find_ci(tag, name, from) {
        from = i + 1;
        if i > 0 && word(tag.as_bytes()[i - 1]) { continue; }
        let Some(r) = tag[i + name.len()..].trim_start_matches(space).strip_prefix('=') else { continue };
        let r = r.trim_start_matches(space);
        let Some(q) = r.chars().next().filter(|c| *c == '"' || *c == '\'') else { continue };
        if let Some(end) = r[1..].find(q) { return Some(&r[1..=end]); }
    }
    None
}
fn convert(kind: &str, raw: &str) -> Value {
    match kind {
        "number" | "hue" => { let n = js::to_number(Some(&raw.into())); if n.is_finite() { js::num(n) } else { 0.into() } }
        "boolean" => (raw == "1" || raw.to_lowercase() == "true").into(),
        _ => raw.into(),
    }
}
#[derive(Default)]
pub struct Meta { pub title: String, pub description: String, pub publisher: String, pub properties: Vec<Value>, pub screen_capture: bool }
pub fn parse(html: &str) -> Meta {
    let head = find_ci(html, "<head", 0).and_then(|a| find_ci(html, "</head>", a + 5).map(|b| &html[a..b + 7])).unwrap_or(html);
    let mut m = Meta { title: find_ci(head, "<title>", 0).and_then(|a| find_ci(head, "</title>", a + 7).map(|b| trim(&head[a + 7..b]).to_string())).unwrap_or_default(), ..Meta::default() };
    let mut from = 0;
    while let Some(a) = find_ci(head, "<meta", from) {
        from = a + 5;
        if head.as_bytes().get(from).is_some_and(|b| word(*b)) { continue; }
        let Some(end) = head[from..].find('>') else { break };
        from += end + 1;
        let tag = &head[a..from];
        if attr(tag, "screen-capture") == Some("true") { m.screen_capture = true; }
        if let Some(prop) = attr(tag, "property").filter(|p| !p.is_empty()) {
            let kind = attr(tag, "type").filter(|t| !t.is_empty()).unwrap_or("textfield").to_lowercase();
            let mut p = json!({ "property": prop, "label": attr(tag, "label").filter(|l| !l.is_empty()).unwrap_or(prop), "type": kind });
            for k in ["min", "max", "step"] { if let Some(v) = attr(tag, k) { p[k] = js::num(js::to_number(Some(&v.into()))); } }
            p["tooltip"] = attr(tag, "tooltip").unwrap_or("").into();
            if let Some(v) = attr(tag, "values") { p["values"] = v.split(',').map(trim).filter(|s| !s.is_empty()).collect::<Vec<_>>().into(); }
            p["default"] = match attr(tag, "default") {
                Some(raw) => convert(&kind, raw),
                None => match kind.as_str() {
                    "boolean" => false.into(), "number" | "hue" => p.get("min").cloned().unwrap_or(0.into()), "color" => "#ffffff".into(),
                    _ => p.get("values").and_then(|v| v.get(0)).cloned().unwrap_or("".into()),
                },
            };
            m.properties.push(p);
            continue;
        }
        if let Some(d) = attr(tag, "description") { m.description = d.into(); }
        if let Some(d) = attr(tag, "publisher") { m.publisher = d.into(); }
    }
    m
}

fn names(dir: &Path) -> Vec<String> { fs::read_dir(dir).map(|d| d.flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect()).unwrap_or_default() }
/// Capa: imagem com o mesmo nome do efeito, na mesma pasta.
pub fn find_image(file: &Path, listing: Option<&[String]>) -> Option<PathBuf> {
    let dir = file.parent()?;
    let base = files::stem(&file.to_string_lossy()).to_lowercase();
    let own;
    let list = match listing { Some(l) => l, None => { own = names(dir); &own } };
    list.iter().find(|f| {
        let ext = files::ext_name(f).to_lowercase();
        // como no original: o nome só perde a extensão quando ela já está em minúsculas
        IMAGE_EXTS.contains(&ext.as_str()) && f.strip_suffix(&ext).unwrap_or(f).to_lowercase() == base
    }).map(|f| dir.join(f))
}
fn walk(dir: &Path, out: &mut Vec<PathBuf>, depth: u32) {
    if depth > 4 { return; }
    for e in fs::read_dir(dir).into_iter().flatten().flatten() {
        if e.file_type().is_ok_and(|t| t.is_dir()) { walk(&e.path(), out, depth + 1); } else if is_html(&e.file_name().to_string_lossy()) { out.push(e.path()); }
    }
}

pub struct Source { pub key: String, pub dir: PathBuf, pub removable: bool }
struct Effect { id: String, file: PathBuf, removable: bool, image: Option<PathBuf>, info: Map<String, Value> }
pub struct Catalog { sources: Vec<Source>, thumb_dir: PathBuf, pub user_dir: PathBuf, list: Vec<Effect> }
impl Catalog {
    pub fn new(sources: Vec<Source>, thumb_dir: PathBuf, user_dir: PathBuf) -> Self { Self { sources, thumb_dir, user_dir, list: vec![] } }
    pub fn scan(&mut self) {
        self.list.clear();
        let mut listings: HashMap<PathBuf, Vec<String>> = HashMap::new();
        for src in &self.sources {
            let mut found = vec![];
            walk(&src.dir, &mut found, 0);
            for file in found {
                let (html, mtime) = match files::read_text(&file).and_then(|h| Ok((h, fs::metadata(&file)?.modified()?))) { Ok(r) => r, Err(e) => { crate::warn!("Efeito inválido {} {e}", file.display()); continue; } };
                let m = parse(&html);
                let rel = file.strip_prefix(&src.dir).unwrap_or(&file).to_string_lossy().replace('\\', "/");
                let id = format!("{}:{rel}", src.key);
                let dir = file.parent().unwrap_or(&src.dir).to_path_buf();
                let image = find_image(&file, Some(listings.entry(dir.clone()).or_insert_with(|| names(&dir))));
                let d = mtime.duration_since(UNIX_EPOCH).unwrap_or_default();
                let text = |s: String, or: &str| if s.is_empty() { or.to_string() } else { s };
                let Value::Object(info) = json!({
                    "id": id, "source": src.key, "removable": src.removable, "name": text(m.title, &files::stem(&file.to_string_lossy())),
                    "description": m.description, "publisher": text(m.publisher, "Desconhecido"), "properties": m.properties,
                    "screen": m.screen_capture && src.key == "builtin", // só o que vem com o app pode capturar a tela
                    "category": rel.split_once('/').map_or("", |r| r.0), "image": image.as_deref().map(files::file_url),
                    "thumb": if image.is_some() { None } else { self.thumb_url(&id) }, "mtime": js::num(d.as_secs() as f64 * 1000.0 + f64::from(d.subsec_nanos()) / 1e6)
                }) else { unreachable!() };
                let e = Effect { file, removable: src.removable, image, info, id };
                match self.list.iter().position(|x| x.id == e.id) { Some(i) => self.list[i] = e, None => self.list.push(e) }
            }
        }
    }
    /// Efeitos do pacote que vem com o app: a janela mostra nome e descrição traduzidos.
    pub fn mark_extra(&mut self, file: &str, extras_id: &str) { if let Some(e) = self.list.iter_mut().find(|e| files::same_path(&e.file.to_string_lossy(), file)) { e.info.insert("extrasId".into(), extras_id.into()); } }
    pub fn list(&self) -> Value { self.list.iter().map(|e| Value::Object(e.info.clone())).collect() }
    pub fn read(&self, id: &str) -> Result<Option<String>, String> { self.list.iter().find(|e| e.id == id).map(|e| files::read_text(&e.file).map_err(|x| format!("{x}, open '{}'", e.file.display()))).transpose() }
    pub fn files(&self) -> Vec<(String, String)> { self.list.iter().map(|e| (e.file.to_string_lossy().into_owned(), e.id.clone())).collect() }
    pub fn id_for(&self, file: &str) -> Option<String> { self.list.iter().find(|e| files::same_path(&e.file.to_string_lossy(), file)).map(|e| e.id.clone()) }
    fn thumb_file(&self, id: &str) -> PathBuf { self.thumb_dir.join(sha1_hex(id.as_bytes()) + ".png") }
    pub fn thumb_url(&self, id: &str) -> Option<String> { let f = self.thumb_file(id); f.exists().then(|| files::file_url(&f)) }
    /// Grava a miniatura (PNG em data URL) e devolve a URL file:// dela.
    pub fn save_thumb(&self, id: &str, data: &str) -> Result<Option<String>, String> {
        let Some(b) = data.strip_prefix("data:image/png;base64,") else { return Ok(None) };
        let f = self.thumb_file(id);
        fs::create_dir_all(&self.thumb_dir).and_then(|()| fs::write(&f, b64::decode(b.split(',').next().unwrap_or("")))).map_err(|e| e.to_string())?;
        Ok(Some(files::file_url(&f)))
    }
    /// Efeito que pode ser desinstalado: o arquivo dele.
    pub fn removable(&self, id: &str) -> Option<PathBuf> { self.list.iter().find(|e| e.id == id && e.removable).map(|e| e.file.clone()) }
    /// Apaga o efeito e a capa.
    pub fn remove(&self, id: &str) -> std::io::Result<()> {
        let Some(e) = self.list.iter().find(|e| e.id == id && e.removable) else { return Ok(()) };
        remove_file(&e.file)?;
        e.image.as_deref().map_or(Ok(()), remove_file)
    }
}
/// Já não existir não é erro.
pub fn remove_file(f: &Path) -> std::io::Result<()> { match fs::remove_file(f) { Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e), _ => Ok(()) } }
pub fn file_of(u: &str) -> Option<PathBuf> { u.starts_with("file:").then(|| url::to_path(u)).flatten() }
