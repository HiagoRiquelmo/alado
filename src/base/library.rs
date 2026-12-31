//! Biblioteca de mídia: imagens, GIFs e vídeos do papel de parede e da tela do watercooler.
//! Os arquivos são COPIADOS para <dados>\biblioteca com o nome pelo conteúdo (SHA-256): importar de novo não duplica.
//! Cada item diz em quais abas aparece (scopes); o arquivo só sai do disco quando sai da última.
use super::{clock, files, js, transform::Transform};
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};
use std::{fs, io::{self, Read}, path::{Path, PathBuf}};

const VIDEO: [&str; 4] = [".mp4", ".webm", ".mov", ".m4v"];
const ANIMATED: [&str; 3] = [".gif", ".webp", ".apng"];
const STILL: [&str; 4] = [".png", ".jpg", ".jpeg", ".bmp"];
pub const SCOPES: [&str; 2] = ["wallpaper", "cooler"];
pub fn exts() -> impl Iterator<Item = &'static str> { VIDEO.into_iter().chain(ANIMATED).chain(STILL) }
pub fn scope_of(s: &str) -> Option<&'static str> { SCOPES.into_iter().find(|x| *x == s) }
pub fn kind_of(ext: &str) -> &'static str { if VIDEO.contains(&ext) { "video" } else if ANIMATED.contains(&ext) { "animated" } else { "image" } }
/// A tela do watercooler não toca vídeo.
pub fn accepts(scope: &str, ext: &str) -> bool { exts().any(|e| e == ext) && !(scope == "cooler" && VIDEO.contains(&ext)) }
pub fn is_mp4(ext: &str) -> bool { matches!(ext, ".mp4" | ".mov" | ".m4v") }

/// Os 24 primeiros caracteres do SHA-256 do conteúdo.
pub fn content_id(file: &Path) -> io::Result<String> {
    let (mut f, mut h, mut buf) = (fs::File::open(file)?, Sha256::new(), vec![0u8; 256 * 1024]);
    loop { let n = f.read(&mut buf)?; if n == 0 { break; } h.update(&buf[..n]); }
    Ok(h.finalize().iter().take(12).map(|b| format!("{b:02x}")).collect())
}

pub type Item = Map<String, Value>;
#[derive(Default, Debug)]
pub struct Added { pub added: Vec<String>, pub duplicates: Vec<String>, pub skipped: Vec<(String, &'static str)> }
impl Added {
    pub fn first(&self) -> Option<&String> { self.added.first().or(self.duplicates.first()) }
    pub fn json(&self) -> Value { json!({ "added": self.added, "duplicates": self.duplicates, "skipped": self.skipped.iter().map(|(f, r)| json!({ "file": f, "reason": r })).collect::<Vec<_>>() }) }
}

pub struct Library { pub dir: PathBuf, thumb_dir: PathBuf, index: PathBuf, pub items: Vec<Item> }

fn s<'a>(i: &'a Item, k: &str) -> &'a str { i.get(k).and_then(Value::as_str).unwrap_or("") }
pub fn in_scope(i: &Item, scope: &str) -> bool { i.get("scopes").and_then(Value::as_array).is_some_and(|a| a.iter().any(|x| x == scope)) }
fn scopes(keep: impl Fn(&str) -> bool) -> Value { SCOPES.into_iter().filter(|x| keep(x)).collect::<Vec<_>>().into() }
/// { ...item[campo], [aba]: valor }
fn put(i: &mut Item, field: &str, scope: &str, v: Value) {
    if !i.get(field).is_some_and(Value::is_object) { i.insert(field.into(), json!({})); }
    i[field][scope] = v;
}

impl Library {
    pub fn open(data_dir: &Path) -> io::Result<Self> {
        let dir = data_dir.join("biblioteca");
        let mut l = Library { thumb_dir: dir.join("miniaturas"), index: dir.join("biblioteca.json"), dir, items: vec![] };
        fs::create_dir_all(&l.thumb_dir)?;
        if let Value::Array(a) = files::read_json(&l.index, json!([])) {
            // arquivo apagado por fora: some da lista em vez de aparecer quebrado
            l.items = a.into_iter().filter_map(|v| if let Value::Object(m) = v { Some(m) } else { None }).filter(|i| l.file_of(i).exists()).collect();
        }
        Ok(l)
    }
    pub fn save(&self) -> io::Result<()> { files::write_json(&self.index, &Value::Array(self.items.iter().cloned().map(Value::Object).collect()), 1) }
    pub fn file_of(&self, i: &Item) -> PathBuf { self.dir.join(format!("{}{}", s(i, "id"), s(i, "ext"))) }
    pub fn thumb_of(&self, i: &Item) -> PathBuf { self.thumb_dir.join(format!("{}.png", s(i, "id"))) }
    pub fn get(&self, id: &str) -> Option<&Item> { self.items.iter().find(|i| s(i, "id") == id) }
    fn pos(&self, id: &str) -> Option<usize> { self.items.iter().position(|i| s(i, "id") == id) }
    pub fn by_path(&self, file: &str) -> Option<&Item> { self.items.iter().find(|i| files::same_path(&self.file_of(i).to_string_lossy(), file)) }
    pub fn is_inside(&self, file: &str) -> bool { files::is_inside(file, &self.dir) }

    /// Lista para a janela. Numa prateleira, os usados por último vêm primeiro; depois os mais novos.
    pub fn list(&self, scope: Option<&str>) -> Value {
        let at = |i: &Item| js::to_number(i.get("addedAt"));
        let used = |i: &Item| scope.map_or(0.0, |sc| { let v = i.get("usedAt").and_then(|u| u.get(sc)); if js::truthy(v) { js::to_number(v) } else { 0.0 } });
        let mut v: Vec<&Item> = self.items.iter().filter(|i| scope.is_none_or(|sc| in_scope(i, sc))).collect();
        v.sort_by(|a, b| used(b).total_cmp(&used(a)).then_with(|| at(b).partial_cmp(&at(a)).unwrap_or(std::cmp::Ordering::Equal)));
        v.into_iter().map(|i| {
            let (mut o, th) = (i.clone(), self.thumb_of(i));
            o.insert("url".into(), files::file_url(&self.file_of(i)).into());
            o.insert("thumb".into(), if th.exists() { files::file_url(&th).into() } else { Value::Null });
            o.insert("canGoTo".into(), scopes(|sc| accepts(sc, s(i, "ext"))));
            Value::Object(o)
        }).collect()
    }
    pub fn total_bytes(&self, scope: Option<&str>) -> f64 {
        self.items.iter().filter(|i| scope.is_none_or(|sc| in_scope(i, sc))).filter_map(|i| i.get("size")?.as_f64()).sum()
    }
    /// Itens de antes das prateleiras: decide uma vez e grava.
    pub fn assign_scopes(&mut self, f: impl Fn(&Item) -> Vec<&'static str>) -> io::Result<()> {
        let mut changed = false;
        for i in &mut self.items {
            if i.get("scopes").and_then(Value::as_array).is_none_or(|a| a.is_empty()) { let v = f(i); i.insert("scopes".into(), v.into()); changed = true; }
        }
        if changed { self.save()?; }
        Ok(())
    }
    /// Põe ou tira um item de uma prateleira, sem apagar o arquivo.
    pub fn set_scope(&mut self, id: &str, scope: &str, on: bool) -> io::Result<bool> {
        let (Some(p), Some(sc)) = (self.pos(id), scope_of(scope)) else { return Ok(false) };
        let i = &mut self.items[p];
        if on && !accepts(sc, s(i, "ext")) { return Ok(false); }
        // sem prateleira nenhuma o item sumiria: para isso existe remove()
        if !on && !i.get("scopes").and_then(Value::as_array).is_some_and(|a| a.iter().any(|x| x != sc)) { return Ok(false); }
        let v = scopes(|x| if x == sc { on } else { in_scope(i, x) });
        i.insert("scopes".into(), v);
        self.save()?;
        Ok(true)
    }

    /// Copia arquivos para a biblioteca. link: arquivo do próprio app, que nunca muda; basta outro nome para ele.
    pub fn add(&mut self, list: &[String], scope: &str, link: bool) -> Added {
        let scope = scope_of(scope).unwrap_or("wallpaper");
        let mut out = Added::default();
        for file in list {
            let ext = files::ext_name(file).to_lowercase();
            if !accepts(scope, &ext) { out.skipped.push((file.clone(), "type")); continue; }
            match self.add_one(file, &ext, scope, link, &mut out) { Ok(true) => {} Ok(false) => out.skipped.push((file.clone(), "missing")), Err(_) => out.skipped.push((file.clone(), "error")) }
        }
        out
    }
    fn add_one(&mut self, file: &str, ext: &str, scope: &str, link: bool, out: &mut Added) -> io::Result<bool> {
        let (path, st) = (Path::new(file), fs::metadata(file)?);
        if !st.is_file() { return Ok(false); }
        let id = content_id(path)?;
        if self.get(&id).is_none() {
            let dest = self.dir.join(format!("{id}{ext}"));
            if link { let _ = fs::remove_file(&dest); }
            if !link || fs::hard_link(path, &dest).is_err() { fs::copy(path, &dest)?; }
        }
        let r = self.adopt(file, ext, &id, scope)?;
        out.added.extend(r.added);
        out.duplicates.extend(r.duplicates);
        Ok(true)
    }
    /// Registra na prateleira um arquivo que já está na pasta da biblioteca com o nome certo.
    pub fn adopt(&mut self, file: &str, ext: &str, id: &str, scope: &str) -> io::Result<Added> {
        let mut out = Added::default();
        if let Some(p) = self.pos(id) { // mesmo conteúdo já está aqui: só aparece também nesta prateleira
            if in_scope(&self.items[p], scope) { out.duplicates.push(id.into()); return Ok(out); }
            let v = scopes(|x| x == scope || in_scope(&self.items[p], x));
            self.items[p].insert("scopes".into(), v);
            self.save()?;
            out.added.push(id.into());
            return Ok(out);
        }
        let Value::Object(item) = json!({ "id": id, "ext": ext, "name": files::stem(file), "kind": kind_of(ext), "size": fs::metadata(file)?.len(), "addedAt": clock::now_ms(), "scopes": [scope] }) else { unreachable!() };
        self.items.push(item);
        self.save()?;
        out.added.push(id.into());
        Ok(out)
    }

    /// Guarda a miniatura (PNG) e devolve a URL dela.
    pub fn save_thumb(&self, id: &str, png: &[u8]) -> io::Result<Option<String>> {
        let Some(i) = self.get(id) else { return Ok(None) };
        fs::write(self.thumb_of(i), png)?;
        Ok(Some(files::file_url(&self.thumb_of(i))))
    }
    /// Marca como usado agora: a aba mostra os usados por último primeiro.
    pub fn touch(&mut self, id: &str, scope: &str) -> io::Result<bool> { self.mark(id, scope, "usedAt", clock::now_ms().into()) }
    /// Guarda o recorte escolhido para o item numa prateleira.
    pub fn set_crop(&mut self, id: &str, scope: &str, t: &Value) -> io::Result<bool> { self.mark(id, scope, "crop", Transform::from(t).json()) }
    fn mark(&mut self, id: &str, scope: &str, field: &str, v: Value) -> io::Result<bool> {
        let (Some(p), Some(sc)) = (self.pos(id), scope_of(scope)) else { return Ok(false) };
        put(&mut self.items[p], field, sc, v);
        self.save()?;
        Ok(true)
    }
    pub fn rename(&mut self, id: &str, name: &str) -> io::Result<bool> {
        let name = name.trim_matches(|c: char| c.is_whitespace() || c == '\u{feff}');
        let Some(p) = self.pos(id).filter(|_| !name.is_empty()) else { return Ok(false) };
        let cut = String::from_utf16_lossy(&name.encode_utf16().take(120).collect::<Vec<_>>());
        self.items[p].insert("name".into(), cut.into());
        self.save()?;
        Ok(true)
    }
    /// Apaga o arquivo e a miniatura. Em uso por outro programa: erro, e o item continua na lista.
    pub fn remove(&mut self, id: &str) -> io::Result<bool> {
        let Some(p) = self.pos(id) else { return Ok(false) };
        match fs::remove_file(self.file_of(&self.items[p])) { Err(e) if e.kind() != io::ErrorKind::NotFound => return Err(e), _ => {} }
        let _ = fs::remove_file(self.thumb_of(&self.items[p]));
        self.items.remove(p);
        self.save()?;
        Ok(true)
    }
}
