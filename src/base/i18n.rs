//! Textos do app: locales/<idioma>/<área>.json, com a chave "<área>.<nome>". pt-BR é o padrão e a reserva.
use super::{files, js};
use serde_json::{Map, Value};
use std::{path::Path, sync::Arc};
pub const DEFAULT_LANG: &str = "pt-BR";
pub const LANGS: [(&str, &str); 3] = [("pt-BR", "Português (Brasil)"), ("en", "English"), ("es", "Español")];

#[derive(Clone)]
pub struct I18n { pub lang: &'static str, pub dict: Arc<Map<String, Value>>, pub base: Arc<Map<String, Value>> }

pub fn normalize(lang: &str) -> &'static str { LANGS.iter().find(|l| l.0 == lang).map_or(DEFAULT_LANG, |l| l.0) }

fn load_dict(dir: &Path) -> Map<String, Value> {
    let mut names: Vec<String> = std::fs::read_dir(dir).map(|d| d.flatten().map(|e| e.file_name().to_string_lossy().into_owned()).filter(|n| n.ends_with(".json")).collect()).unwrap_or_default();
    names.sort();
    let mut out = Map::new();
    for n in names {
        match files::read_text(&dir.join(&n)).ok().and_then(|t| serde_json::from_str::<Map<String, Value>>(&t).ok()) {
            Some(m) => for (k, v) in m { out.insert(format!("{}.{k}", &n[..n.len() - 5]), v); },
            None => crate::error!("Idioma ilegível: {n}"),
        }
    }
    out
}

/// `new Intl.PluralRules(idioma).select(n)` para os três idiomas do app (regras do CLDR).
pub fn plural(lang: &str, n: f64) -> &'static str {
    let n = n.abs();
    let many = n != 0.0 && n.fract() == 0.0 && n % 1e6 == 0.0;
    match lang {
        "en" => if n == 1.0 { "one" } else { "other" },
        "es" => if n == 1.0 { "one" } else if many { "many" } else { "other" },
        _ => if n < 2.0 { "one" } else if many { "many" } else { "other" },
    }
}

/// Escolhe o plural (se houver) e troca as variáveis {nome}.
pub fn format(entry: &Value, vars: Option<&Map<String, Value>>, lang: &str) -> Option<String> {
    let s = match entry {
        Value::Object(m) => { let zero = Value::from(0); let n = vars.and_then(|v| v.get("n")).filter(|v| !v.is_null()).unwrap_or(&zero); m.get(plural(lang, js::to_number(Some(n)))).filter(|v| !v.is_null()).or_else(|| m.get("other"))? }
        v => v,
    }.as_str()?;
    let Some(vars) = vars else { return Some(s.into()) };
    let (mut out, mut rest) = (String::new(), s);
    while let Some(i) = rest.find('{') {
        out.push_str(&rest[..i]);
        let after = &rest[i + 1..];
        let end = after.find(|c: char| !(c.is_ascii_alphanumeric() || c == '_')).unwrap_or(after.len());
        match vars.get(&after[..end]) {
            Some(v) if end > 0 && after[end..].starts_with('}') => { out.push_str(&js::to_str(v)); rest = &after[end + 1..]; }
            _ => { out.push('{'); rest = after; }
        }
    }
    out.push_str(rest);
    Some(out)
}

impl I18n {
    pub fn new(locales: &Path, lang: &str) -> Self {
        let lang = normalize(lang);
        let base = Arc::new(load_dict(&locales.join(DEFAULT_LANG)));
        let dict = if lang == DEFAULT_LANG { base.clone() } else { Arc::new(load_dict(&locales.join(lang))) };
        I18n { lang, dict, base }
    }
    pub fn t(&self, key: &str) -> String { self.tv(key, None) }
    pub fn tv(&self, key: &str, vars: Option<&Map<String, Value>>) -> String {
        self.dict.get(key).filter(|v| !v.is_null()).or_else(|| self.base.get(key)).and_then(|e| format(e, vars, self.lang)).unwrap_or_else(|| key.into())
    }
}
