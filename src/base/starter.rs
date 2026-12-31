//! Mídia que já vem com o app (biblioteca-inicial, uma pasta por prateleira). Fica "para instalar": instalar copia para a
//! biblioteca; excluir da biblioteca devolve o item à lista. Instalado = a biblioteca tem o mesmo conteúdo na prateleira.
use super::{files, library::{self, accepts, content_id, kind_of, scope_of, Library}, store::Store};
use serde_json::{json, Map, Value};
use std::{fs, io, path::{Path, PathBuf}, time::UNIX_EPOCH};

pub struct Starter { pub dir: PathBuf, pub thumb_dir: PathBuf, pub store: Store, pub delete_files: bool, pub thumbnail: fn(&Path) -> Option<Vec<u8>> }
struct Media { key: String, file: PathBuf, stem: String, ext: String, size: u64, mtime: f64 }

impl Starter {
    fn texts(&self, name: &str) -> Map<String, Value> { files::read_text(&self.dir.join(name)).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default() }
    fn files(&self, scope: &str) -> Vec<Media> {
        let mut names: Vec<String> = fs::read_dir(self.dir.join(scope)).map(|d| d.flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect()).unwrap_or_default();
        names.sort_by(|a, b| a.encode_utf16().cmp(b.encode_utf16()));
        names.into_iter().filter_map(|f| {
            let (file, ext) = (self.dir.join(scope).join(&f), files::ext_name(&f).to_lowercase());
            if !accepts(scope, &ext) { return None; }
            let st = fs::metadata(&file).ok()?;
            let d = st.modified().ok()?.duration_since(UNIX_EPOCH).unwrap_or_default();
            Some(Media { key: format!("{scope}/{f}"), stem: files::stem(&f), file, ext, size: st.len(), mtime: d.as_secs() as f64 * 1000.0 + f64::from(d.subsec_nanos()) / 1e6 })
        }).collect()
    }
    fn find(&self, key: &str, scope: &str) -> Option<Media> { self.files(scope_of(scope)?).into_iter().find(|m| m.key == key) }
    fn ids(&self) -> Map<String, Value> { match self.store.get("starterIds") { Some(Value::Object(m)) => m, _ => Map::new() } }
    /// id que o arquivo teria na biblioteca, guardado para não ler 60 MB a cada abertura da aba.
    fn id_of(&self, m: &Media) -> io::Result<String> {
        let mut ids = self.ids();
        if let Some(c) = ids.get(&m.key) {
            if c["size"].as_u64() == Some(m.size) && c["mtime"].as_f64() == Some(m.mtime) { if let Some(id) = c["id"].as_str() { return Ok(id.into()); } }
        }
        let id = content_id(&m.file)?;
        ids.insert(m.key.clone(), json!({ "id": id, "size": m.size, "mtime": super::js::num(m.mtime) }));
        self.store.set("starterIds", Some(Value::Object(ids)));
        Ok(id)
    }
    fn thumb(&self, m: &Media, id: &str) -> Option<String> {
        let out = self.thumb_dir.join(format!("{id}.png"));
        if !out.exists() {
            let png = (self.thumbnail)(&m.file)?;
            fs::create_dir_all(&self.thumb_dir).ok()?;
            fs::write(&out, png).ok()?;
        }
        Some(files::file_url(&out))
    }
    fn removed(&self) -> Vec<String> {
        let mut out: Vec<String> = vec![];
        if let Some(Value::Array(a)) = self.store.get("starterRemoved") { for v in a { if let Value::String(s) = v { if !out.contains(&s) { out.push(s); } } } }
        out
    }

    /// O que ainda dá para instalar nesta prateleira: { items, removed: n }.
    pub fn list(&self, lib: &Library, scope: &str) -> Value {
        let Some(scope) = scope_of(scope) else { return json!({ "items": [], "removed": 0 }) };
        let (names, about, gone) = (self.texts("nomes.json"), self.texts("descricoes.json"), self.removed());
        let mut items = vec![];
        for m in self.files(scope).into_iter().filter(|m| !gone.contains(&m.key)) {
            let id = match self.id_of(&m) { Ok(id) => id, Err(e) => { crate::error!("Biblioteca (para instalar): {} {e}", m.key); continue; } };
            if lib.get(&id).is_some_and(|i| library::in_scope(i, scope)) { continue; }
            let name = names.get(&m.key).and_then(Value::as_str).filter(|s| !s.is_empty()).unwrap_or(&m.stem);
            items.push(json!({ "key": m.key, "name": name, "kind": kind_of(&m.ext), "size": m.size, "thumb": self.thumb(&m, &id),
                "ext": m.ext[1..].to_uppercase(), "description": about.get(&m.key).and_then(Value::as_str).unwrap_or(""), "url": files::file_url(&m.file) }));
        }
        json!({ "items": items, "removed": gone.iter().filter(|k| k.starts_with(&format!("{scope}/"))).count() })
    }
    /// "Excluir do app": some de "Para instalar"; no app instalado o arquivo também é apagado.
    pub fn remove(&self, key: &str, scope: &str) -> bool {
        let Some(m) = self.find(key, scope) else { return false };
        let mut gone = self.removed();
        if !gone.iter().any(|k| k == key) { gone.push(key.into()); }
        self.store.set("starterRemoved", Some(gone.into()));
        if self.delete_files { let _ = fs::remove_file(&m.file); } // pasta protegida: fica só escondida
        if let Some(id) = self.ids().get(key).and_then(|c| c["id"].as_str()) { let _ = fs::remove_file(self.thumb_dir.join(format!("{id}.png"))); }
        true
    }
    /// Volta a mostrar os excluídos desta prateleira.
    pub fn restore(&self, scope: &str) -> usize {
        let Some(scope) = scope_of(scope) else { return 0 };
        let all = self.removed();
        let keep: Vec<String> = all.iter().filter(|k| !k.starts_with(&format!("{scope}/"))).cloned().collect();
        let n = all.len() - keep.len();
        self.store.set("starterRemoved", Some(keep.into()));
        n
    }
    pub fn install(&self, lib: &mut Library, key: &str, scope: &str) -> Value {
        let Some(m) = self.find(key, scope) else { return json!({ "ok": false }) };
        let r = lib.add(&[m.file.to_string_lossy().into_owned()], scope, true);
        let id = r.first().cloned();
        let have = id.as_deref().and_then(|i| lib.get(i)).map(|i| i.get("name").and_then(Value::as_str) == Some(&m.stem));
        // nome bonito só no item recém-copiado (um arquivo igual que o usuário já tinha mantém o nome dele)
        if let (Some(true), Some(id), Some(nice)) = (have, &id, self.texts("nomes.json").get(key).and_then(Value::as_str)) {
            if let Err(e) = lib.rename(id, nice) { crate::error!("Biblioteca: {e}"); }
        }
        json!({ "ok": have.is_some(), "id": id })
    }
}
