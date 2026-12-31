//! Componentes ARGB (ventoinhas, fitas, anéis) do usuário, em arquivos JSON. Os genéricos são gerados pela janela.
use crate::base::{files, js};
use serde_json::Value;
use std::{fs, path::{Path, PathBuf}};

fn load(p: &Path) -> Option<Value> {
    let mut c: Value = serde_json::from_str(&files::read_text(p).ok()?).ok()?;
    let n = c.get("LedCoordinates")?.as_array().filter(|a| !a.is_empty())?.len();
    if !c.get("Width")?.is_number() || !c.get("Height")?.is_number() { return None; }
    c["LedCount"] = n.into();
    if c.get("LedMapping").and_then(Value::as_array).is_none_or(|a| a.len() != n) { c["LedMapping"] = (0..n).collect::<Vec<_>>().into(); }
    if !c.get("LedNames").is_some_and(Value::is_array) { c["LedNames"] = (1..=n).map(|i| format!("Led {i}")).collect::<Vec<_>>().into(); }
    if !js::truthy(c.get("DisplayName")) {
        let name = p.file_name()?.to_string_lossy().into_owned();
        c["DisplayName"] = c.get("ProductName").filter(|v| js::truthy(Some(v))).cloned().unwrap_or_else(|| name.strip_suffix(".json").unwrap_or(&name).into());
    }
    for (k, d) in [("Brand", "Desconhecida"), ("Type", "Outro")] { if !js::truthy(c.get(k)) { c[k] = d.into(); } }
    Some(c)
}
fn folder(dir: &Path, out: &mut Vec<Value>) {
    for e in fs::read_dir(dir).into_iter().flatten().flatten() {
        if e.file_type().is_ok_and(|t| t.is_dir()) { folder(&e.path(), out); } else if e.file_name().to_string_lossy().to_lowercase().ends_with(".json") { out.extend(load(&e.path())); }
    }
}
pub fn list(folders: &[PathBuf]) -> Value { let mut out = vec![]; for f in folders { folder(f, &mut out); } out.into() }
