//! Migrações de dados de versões antigas. Cada uma confere se ainda há algo a migrar; nenhuma impede o app de abrir.
//! Compatibilidade (não renomear): "RGB Studio" e "Hydraflow" são os nomes antigos do app.
use super::{clock, files, js, library::Library, store::Store};
use serde_json::{json, Value};
use std::{collections::HashMap, fs, io, path::Path};

/// Pastas do Windows que as migrações usam.
pub struct Dirs<'a> { pub documents: &'a Path, pub app_data: &'a Path, pub data: &'a Path }

fn swap_paths(file: &Path, pairs: &[(&Path, &Path)]) -> io::Result<()> {
    if !file.exists() { return Ok(()); }
    let text = pairs.iter().fold(files::read_text(file)?, |t, (a, b)| t.replace(&js::escaped(&a.to_string_lossy()), &js::escaped(&b.to_string_lossy())));
    fs::write(file, text)
}
fn read(file: &Path) -> Option<Value> { serde_json::from_str(&files::read_text(file).ok()?).ok() }

/// "RGB Studio" virou "Hydraflow": pasta em Documentos e dados do app. Roda antes de as configurações abrirem.
pub fn from_rgb_studio(d: &Dirs) { if let Err(e) = rgb_studio(d) { crate::error!("Migração (RGB Studio): {e}"); } }
fn rgb_studio(d: &Dirs) -> io::Result<()> {
    let (old_docs, new_docs) = (d.documents.join("RGBStudio"), d.documents.join("Hydraflow"));
    if old_docs.exists() && !new_docs.exists() {
        fs::rename(&old_docs, &new_docs)?;
        // efeitos obtidos antes da mudança de nome ainda citam o autor antigo
        let dir = new_docs.join("Effects");
        if dir.exists() {
            for e in fs::read_dir(dir)? {
                let p = e?.path();
                let name = p.to_string_lossy().to_lowercase();
                if !name.ends_with(".html") && !name.ends_with(".htm") { continue; }
                let text = files::read_text(&p)?;
                if text.contains("<meta publisher=\"RGB Studio\"") { fs::write(&p, text.replacen("<meta publisher=\"RGB Studio\"", "<meta publisher=\"Hydraflow\"", 1))?; }
            }
        }
    }
    let old = d.app_data.join("RGB Studio");
    if old.join("config.json").exists() && !d.data.join("config.json").exists() {
        fs::create_dir_all(d.data)?;
        for i in ["config.json", "thumbs", "explore-installed.json", "explore-cache"] { if old.join(i).exists() { files::copy_all(&old.join(i), &d.data.join(i))?; } }
        for f in ["config.json", "explore-installed.json"] { swap_paths(&d.data.join(f), &[(&old_docs, &new_docs)])?; }
    }
    Ok(())
}

const DATA_ITEMS: [&str; 7] = ["config.json", "biblioteca", "thumbs", "explore-installed.json", "explore-cache", "efeitos-recebidos", "papel-de-parede-ajuste.json"];
const WITH_PATHS: [&str; 4] = ["config.json", "explore-installed.json", "papel-de-parede-ajuste.json", "biblioteca/biblioteca.json"];

/// "Hydraflow" virou "Alado": tudo é COPIADO uma vez; as pastas antigas não são apagadas nem alteradas.
/// O instalador pode já ter criado um config.json novo (com a RAM ativada): essa escolha vale.
pub fn from_hydraflow(d: &Dirs) { if let Err(e) = copy_app(d, "Hydraflow", "Alado", ".migrado-do-hydraflow", true) { crate::error!("Migração (Hydraflow → Alado): {e}"); } }

/// Alado Rust instalado ao lado do original: começa com uma cópia dos dados e dos efeitos dele, sem alterá-los. Num PC que só
/// teve o app com os nomes antigos, vale a mesma migração do original, direto para a pasta própria.
pub fn from_original(d: &Dirs, own_docs: &str) {
    const MARK: &str = ".copiado-do-alado";
    if d.data.join(MARK).exists() { return; }
    let alado = d.app_data.join("Alado").join("config.json").exists() || d.documents.join("Alado").exists();
    if !alado { from_rgb_studio(d); }
    if let Err(e) = copy_app(d, if alado { "Alado" } else { "Hydraflow" }, own_docs, MARK, !alado) { crate::error!("Cópia dos dados do Alado: {e}"); }
}

fn copy_app(d: &Dirs, old_name: &str, new_docs_name: &str, mark: &str, pawnio: bool) -> io::Result<()> {
    let mark = d.data.join(mark);
    if mark.exists() { return Ok(()); }
    let (old_docs, new_docs, old) = (d.documents.join(old_name), d.documents.join(new_docs_name), d.app_data.join(old_name));
    if old_docs.exists() && !new_docs.exists() { files::copy_all(&old_docs, &new_docs)?; }
    if !files::same_path(&old.to_string_lossy(), &d.data.to_string_lossy()) && old.join("config.json").exists() {
        fs::create_dir_all(d.data)?;
        let cfg_file = d.data.join("config.json");
        let fresh = read(&cfg_file); // o que o instalador acabou de gravar (se gravou)
        for i in DATA_ITEMS { if old.join(i).exists() { files::copy_all(&old.join(i), &d.data.join(i))?; } }
        if pawnio && old.join("pawnio").exists() && !d.data.join("pawnio").exists() { files::copy_all(&old.join("pawnio"), &d.data.join("pawnio"))?; }
        for f in WITH_PATHS { swap_paths(&d.data.join(f), &[(&old, d.data), (&old_docs, &new_docs)])?; }
        if let (Some(fresh), Some(mut cfg)) = (fresh.filter(|v| js::truthy(Some(v))), read(&cfg_file).filter(Value::is_object)) {
            if js::truthy(fresh.pointer("/ram/enabled")) { if cfg["ram"].is_object() { cfg["ram"]["enabled"] = true.into(); } else { cfg["ram"] = json!({ "enabled": true }); } }
            fs::write(&cfg_file, js::stringify(&cfg, 2))?;
        }
    }
    fs::create_dir_all(d.data)?;
    fs::write(mark, clock::iso(clock::now_ms()))
}

/// Até a 0.9 o papel de parede e o cooler apontavam para os arquivos originais. Copia tudo para a biblioteca uma vez.
pub fn media_to_library(store: &Store, lib: &mut Library) {
    let (w, c) = (store.get("wallpaper").unwrap_or_default(), store.get("cooler").unwrap_or_default());
    let text = |v: &Value| v.as_str().filter(|s| !s.is_empty()).map(String::from);
    let (file, image) = (text(&w["file"]), text(&c["image"]));
    let mut outside: Vec<String> = vec![];
    for f in w["list"].as_array().into_iter().flatten().filter_map(text).chain(file.clone()).chain(image.clone()) {
        if !lib.is_inside(&f) && Path::new(&f).exists() && !outside.contains(&f) { outside.push(f); }
    }
    if outside.is_empty() && w.get("list").is_none() { return; }
    let mut copy: HashMap<String, String> = HashMap::new();
    for f in outside {
        let scope = if Some(&f) == image.as_ref() && Some(&f) != file.as_ref() { "cooler" } else { "wallpaper" };
        let r = lib.add(std::slice::from_ref(&f), scope, false);
        if let Some(i) = r.first().and_then(|id| lib.get(id)) { let p = lib.file_of(i).to_string_lossy().into_owned(); copy.insert(f, p); }
    }
    let mut next = w.as_object().cloned().unwrap_or_default();
    next.insert("file".into(), json!(file.and_then(|f| copy.get(&f).cloned().or_else(|| Path::new(&f).exists().then_some(f)))));
    next.shift_remove("list");
    store.set("wallpaper", Some(Value::Object(next)));
    if let Some(p) = image.and_then(|i| copy.get(&i).cloned()) { store.set("cooler.image", Some(p.into())); }
}

/// Até a 0.10 a id de uma fita WLED levava o IP com pontos; agora é "wled:192_168_0_5". A posição nos layouts acompanha.
pub fn wled_ids(store: &Store) {
    fn fix(items: Option<&mut Value>) -> bool {
        let Some(Value::Object(m)) = items else { return false };
        let old: Vec<String> = js::keys(m).into_iter().filter(|k| k.starts_with("wled:") && k.contains('.')).cloned().collect();
        for id in &old {
            let to: String = id.chars().map(|c| if c == '.' || c.is_whitespace() || c == '\u{feff}' { '_' } else { c }).collect();
            if let Some(v) = m.get(id).cloned() { if !m.contains_key(&to) { m.insert(to, v); } }
            m.shift_remove(id);
        }
        !old.is_empty()
    }
    let Some(mut l) = store.get("layouts") else { return };
    let mut changed = fix(l.pointer_mut("/working/items"));
    if let Some(Value::Object(list)) = l.get_mut("list") { for v in list.values_mut() { changed |= fix(v.get_mut("items")); } }
    if changed { store.set("layouts", Some(l)); }
}

/// Até a 26.12.4 a tela do cooler só girava de 90 em 90° (cooler.rotation). Agora o giro faz parte do ajuste da imagem.
pub fn cooler_rotation(store: &Store) {
    let Some(Value::Object(mut c)) = store.get("cooler") else { return };
    let Some(rotation) = c.shift_remove("rotation") else { return };
    if js::truthy(Some(&rotation)) {
        let rot = ((js::to_number(Some(&rotation)) % 360.0) + 540.0) % 360.0 - 180.0;
        if !c.get("transform").is_some_and(Value::is_object) { c.insert("transform".into(), json!({})); }
        c["transform"]["rot"] = js::num(if rot.is_nan() { 0.0 } else { rot });
    }
    store.set("cooler", Some(Value::Object(c)));
}

/// v2.8: "Detalhe" da Ambientação virou barra de 1 a 100, e "Suavização" deixou de ser ajuste.
pub fn screen_detail(store: &Store) {
    const FX: &str = "builtin:Basicos/Ambiente da Tela.html";
    fn fix(p: Option<&mut Value>) -> bool {
        let Some(Value::Object(m)) = p else { return false };
        let n = match m.get("detail").and_then(Value::as_str) { Some("Uma cor só") => 1, Some("Baixo") => 25, Some("Médio") => 50, Some("Alto") => 100, _ => 0 };
        if n > 0 { m.insert("detail".into(), n.into()); }
        m.shift_remove("smoothing").is_some() || n > 0
    }
    if let Some(mut p) = store.get("effectParams") { if fix(p.get_mut(FX)) { store.set("effectParams", Some(p)); } }
    if let Some(mut p) = store.get("presets") {
        let mut changed = false;
        if let Some(Value::Object(list)) = p.get_mut(FX) { for v in list.values_mut() { changed |= fix(Some(v)); } }
        if changed { store.set("presets", Some(p)); }
    }
}

/// v2.19.5: mídias que vêm com o app mudaram de nome. Quem já as tinha recebe o nome novo, menos se deu outro nome.
pub fn starter_names(lib: &mut Library) {
    for (id, from, to) in [("afe2b5000974dc16e4dc060a", "Anjo entre Nuvens e Raios Celestiais", "Alado"), ("d69c00d80d6e8d76bf9a4ef2", "Anjo Ascendendo entre Nuvens Douradas", "Alado"), ("188d81fa7add608a5e1dea1e", "waterfront-sem-marca", "Noite Lo-fi no Cais")] {
        if lib.get(id).is_some_and(|i| i.get("name").and_then(Value::as_str) == Some(from)) { if let Err(e) = lib.rename(id, to) { crate::error!("Biblioteca: {e}"); } }
    }
}


#[cfg(test)]
mod tests {
    use super::*;
    fn put(r: &Path, f: &str, t: &str) { let p = r.join(f); fs::create_dir_all(p.parent().unwrap()).unwrap(); fs::write(p, t).unwrap(); }
    /// Roda num PC de mentira e devolve (ajuste guardado, efeitos na pasta própria).
    fn pc(name: &str, files: &[(&str, &str)]) -> (Option<String>, Vec<String>) {
        let r = std::env::temp_dir().join(format!("alado-migra-{}-{name}", std::process::id()));
        let _ = fs::remove_dir_all(&r);
        let (documents, app_data) = (r.join("docs"), r.join("dados"));
        let data = app_data.join("Alado Rust");
        for f in [&documents, &app_data] { fs::create_dir_all(f).unwrap(); }
        for (f, t) in files { put(&r, f, t); }
        put(&r, "dados/Alado Rust/config.json", r#"{"ram":{"enabled":true}}"#); // gravado pelo instalador
        if name == "rgb" { fs::remove_file(data.join("config.json")).unwrap(); }
        let d = Dirs { documents: &documents, app_data: &app_data, data: &data };
        from_original(&d, "Alado Rust");
        let c = read(&data.join("config.json"));
        if name != "rgb" && name != "novo" { assert_eq!(c.as_ref().unwrap()["ram"]["enabled"], true); }
        // só uma vez: a segunda abertura não mexe em nada
        put(&r, "dados/Alado Rust/config.json", r#"{"de":"depois"}"#);
        from_original(&d, "Alado Rust");
        assert_eq!(read(&data.join("config.json")).unwrap()["de"], "depois");
        let fx = fs::read_dir(documents.join("Alado Rust/Effects")).map(|l| l.flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect()).unwrap_or_default();
        let _ = fs::remove_dir_all(&r);
        (c.and_then(|c| c["de"].as_str().map(String::from)), fx)
    }
    #[test]
    fn old_names() {
        let hydra = [("dados/Hydraflow/config.json", r#"{"de":"hydra"}"#), ("docs/Hydraflow/Effects/h.html", "h")];
        let alado = [("dados/Alado/config.json", r#"{"de":"alado"}"#), ("docs/Alado/Effects/a.html", "a")];
        let rgb = [("dados/RGB Studio/config.json", r#"{"de":"rgb"}"#), ("docs/RGBStudio/Effects/r.html", "r")];
        assert_eq!(pc("hydra", &hydra), (Some("hydra".into()), vec!["h.html".into()]));
        assert_eq!(pc("rgb", &rgb), (Some("rgb".into()), vec!["r.html".into()]));
        assert_eq!(pc("alado", &[&hydra[..], &alado[..]].concat()), (Some("alado".into()), vec!["a.html".into()]));
        assert_eq!(pc("novo", &[]), (None, vec![]));
    }
}
