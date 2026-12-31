//! Arquivos do app no Windows: comparação de caminhos, URLs file:// e JSON gravado sem risco de ficar pela metade.
use super::js;
use serde_json::Value;
use std::{fs, io, path::{Path, PathBuf}};

/// `path.resolve(p).toLowerCase()`: o Windows não diferencia maiúsculas de minúsculas.
fn key(p: &str) -> String {
    let a = std::path::absolute(p).unwrap_or_else(|_| PathBuf::from(p)).to_string_lossy().to_lowercase();
    if a.len() > 3 { a.trim_end_matches('\\').to_string() } else { a }
}
pub fn same_path(a: &str, b: &str) -> bool { !a.is_empty() && !b.is_empty() && key(a) == key(b) }
pub fn is_inside(file: &str, dir: &Path) -> bool { !file.is_empty() && key(file).starts_with(&(key(&dir.to_string_lossy()) + "\\")) }

pub fn read_text(file: &Path) -> io::Result<String> { Ok(String::from_utf8_lossy(&fs::read(file)?).into_owned()) }
pub fn with_suffix(file: &Path, suffix: &str) -> PathBuf { let mut s = file.as_os_str().to_owned(); s.push(suffix); s.into() }

/// Ausente: fallback. Ilegível: guarda o original como <arquivo>.bad e devolve fallback.
pub fn read_json(file: &Path, fallback: Value) -> Value {
    if !file.exists() { return fallback; }
    match read_text(file).map_err(|e| e.to_string()).and_then(|t| serde_json::from_str(&t).map_err(|e| e.to_string())) {
        Ok(v) => v,
        Err(e) => {
            crate::error!("{} ilegível, guardado como .bad: {e}", file.file_name().unwrap_or_default().to_string_lossy());
            let _ = fs::rename(file, with_suffix(file, ".bad"));
            fallback
        }
    }
}

/// Grava num temporário e troca: o app fechando no meio não deixa o arquivo cortado.
pub fn write_json(file: &Path, data: &Value, indent: usize) -> io::Result<()> {
    let tmp = with_suffix(file, ".tmp");
    fs::write(&tmp, js::stringify(data, indent))?;
    fs::rename(tmp, file)
}

/// `path.extname(arquivo)`
pub fn ext_name(file: &str) -> String {
    let base = base_name(file);
    match base.rfind('.') { Some(i) if i > 0 && base != ".." => base[i..].to_string(), _ => String::new() }
}
/// `path.basename(arquivo)`
pub fn base_name(file: &str) -> String {
    let t = file.trim_end_matches(['\\', '/']);
    let b = t.rsplit(['\\', '/']).next().unwrap_or("");
    if b.len() > 2 && b.as_bytes()[1] == b':' && b.len() == t.len() { b[2..].to_string() } else { b.to_string() }
}
/// `path.basename(arquivo, path.extname(arquivo))`
pub fn stem(file: &str) -> String { let b = base_name(file); let e = ext_name(file); b[..b.len() - e.len()].to_string() }

/// `pathToFileURL(arquivo).href`
pub fn file_url(file: &Path) -> String {
    let p = std::path::absolute(file).unwrap_or_else(|_| file.to_path_buf()).to_string_lossy().replace('\\', "/");
    let (mut out, p) = match p.strip_prefix("//") { Some(r) => (String::from("file://"), r.to_string()), None => (String::from("file:///"), p) };
    for b in p.bytes() {
        if b <= 0x20 || b >= 0x7f || matches!(b, b'"' | b'#' | b'<' | b'>' | b'?' | b'`' | b'{' | b'}' | b'%' | b'^' | b'[' | b']' | b'|' | b'~') { out.push_str(&format!("%{b:02X}")); } else { out.push(b as char); }
    }
    out
}

/// Copia um arquivo ou uma pasta inteira, substituindo o que já existir.
pub fn copy_all(from: &Path, to: &Path) -> io::Result<()> {
    if !from.is_dir() {
        if let Some(d) = to.parent() { fs::create_dir_all(d)?; }
        return fs::copy(from, to).map(|_| ());
    }
    fs::create_dir_all(to)?;
    for e in fs::read_dir(from)? { let e = e?; copy_all(&e.path(), &to.join(e.file_name()))?; }
    Ok(())
}
