//! `new URL(relativo, base).href` para http, https e file, e a volta de file:// para caminho.
use std::path::PathBuf;
const INVALID: &str = "Invalid URL";

/// (esquema, resto depois de "esquema:") se o texto começar com um esquema.
fn scheme(s: &str) -> Option<(String, &str)> {
    let i = s.find(':')?;
    let n = &s[..i];
    (n.starts_with(|c: char| c.is_ascii_alphabetic()) && n.chars().all(|c| c.is_ascii_alphanumeric() || "+-.".contains(c))).then(|| (n.to_lowercase(), &s[i + 1..]))
}
fn encode(s: &str, extra: &[u8], out: &mut String) {
    for b in s.bytes() { if b <= 0x20 || b >= 0x7f || extra.contains(&b) { out.push_str(&format!("%{b:02X}")); } else { out.push(b as char); } }
}
fn dot(s: &str) -> u8 { match s.to_lowercase().replace("%2e", ".").as_str() { "." => 1, ".." => 2, _ => 0 } }
/// Letra de unidade no começo de um caminho file: não é removida por "..".
fn drive(s: &str) -> bool { let b = s.as_bytes(); b.len() == 2 && b[0].is_ascii_alphabetic() && matches!(b[1], b':' | b'|') }

struct Parts { scheme: String, host: String, path: Vec<String>, query: Option<String>, hash: Option<String> }
impl Parts {
    fn href(&self) -> String {
        let mut o = format!("{}://{}", self.scheme, self.host);
        for p in &self.path { o.push('/'); o.push_str(p); }
        if let Some(q) = &self.query { o.push('?'); o.push_str(q); }
        if let Some(h) = &self.hash { o.push('#'); o.push_str(h); }
        o
    }
    fn add_path(&mut self, p: &str) {
        let n = p.split('/').count();
        for (i, seg) in p.split('/').enumerate() {
            let last = i + 1 == n;
            match dot(seg) {
                2 => { if !(self.path.is_empty() || self.scheme == "file" && self.path.len() == 1 && drive(&self.path[0])) { self.path.pop(); } if last { self.path.push(String::new()); } }
                1 => if last { self.path.push(String::new()); },
                _ => {
                    let mut e = String::new();
                    encode(seg, b"\"#<>?`{}^", &mut e);
                    if self.scheme == "file" && self.path.is_empty() && drive(&e) { e.replace_range(1..2, ":"); }
                    self.path.push(e);
                }
            }
        }
    }
}
fn host(scheme: &str, h: &str) -> Result<String, String> {
    if scheme == "file" { return Ok(if h.eq_ignore_ascii_case("localhost") { String::new() } else { h.to_lowercase() }); }
    let (user, h) = h.rsplit_once('@').map_or(("", h), |(a, b)| (a, b));
    let (name, port) = match h.rsplit_once(':') { Some((a, b)) if !b.contains(']') => (a, b), _ => (h, "") };
    let six = name.strip_prefix('[').and_then(|n| n.strip_suffix(']')).is_some_and(|n| n.parse::<std::net::Ipv6Addr>().is_ok());
    if name.is_empty() || !six && name.contains(['[', ']', ':']) || name.contains(|c: char| c.is_whitespace() || "<>^|%#\\".contains(c)) { return Err(INVALID.into()); }
    let mut o = if user.is_empty() { String::new() } else { format!("{user}@") };
    o.push_str(&name.to_lowercase());
    if !port.is_empty() {
        let p: u16 = port.parse().map_err(|_| INVALID)?;
        if !(scheme == "http" && p == 80 || scheme == "https" && p == 443) { o.push_str(&format!(":{p}")); }
    }
    Ok(o)
}
fn parse(input: &str, base: Option<&Parts>) -> Result<Parts, String> {
    let s: String = input.trim_matches(|c: char| c <= ' ').chars().filter(|c| !matches!(c, '\t' | '\n' | '\r')).collect();
    let (s, hash) = s.split_once('#').map_or((s.as_str(), None), |(a, b)| (a, Some(b)));
    let (s, query) = s.split_once('?').map_or((s, None), |(a, b)| (a, Some(b)));
    let enc = |v: Option<&str>, x: &[u8]| v.map(|v| { let mut o = String::new(); encode(v, x, &mut o); o });
    let s = s.replace('\\', "/");
    let mut p = Parts { scheme: String::new(), host: String::new(), path: vec![], query: enc(query, b"\"#<>'"), hash: enc(hash, b"\"<>`") };
    let rest = match scheme(&s) {
        Some((sc, r)) if matches!(sc.as_str(), "http" | "https" | "file") => {
            if base.is_some_and(|b| b.scheme == sc) && !r.starts_with('/') { p.scheme = sc; r.to_string() }
            else { p.scheme = sc; let r = r.trim_start_matches('/'); if p.scheme == "file" && s[5..].starts_with("//") && !s[5..].starts_with("///") { format!("//{r}") } else if p.scheme == "file" { format!("///{r}") } else { format!("//{r}") } }
        }
        Some(_) => return Err(INVALID.into()),
        None => { p.scheme = base.ok_or(INVALID)?.scheme.clone(); s }
    };
    if let Some(r) = rest.strip_prefix("//") {
        let (h, path) = r.split_once('/').unwrap_or((r, ""));
        if p.scheme == "file" && drive(h) { p.add_path(r); return Ok(p); }
        p.host = host(&p.scheme, h)?;
        p.add_path(path);
        return Ok(p);
    }
    let b = base.ok_or(INVALID)?;
    p.host.clone_from(&b.host);
    if let Some(r) = rest.strip_prefix('/') {
        if p.scheme == "file" && b.path.first().is_some_and(|x| drive(x)) && !drive(r.split('/').next().unwrap_or("")) { p.path.push(b.path[0].clone()); }
        p.add_path(r);
    } else if rest.is_empty() {
        p.path.clone_from(&b.path);
        if query.is_none() { p.query.clone_from(&b.query); }
    } else {
        p.path = b.path[..b.path.len().saturating_sub(1)].to_vec();
        p.add_path(&rest);
    }
    Ok(p)
}
pub fn join(base: &str, rel: &str) -> Result<String, String> { Ok(parse(rel, Some(&parse(base, None)?))?.href()) }
/// `new URL(url).pathname`
pub fn path_name(url: &str) -> String { parse(url, None).map(|p| p.path.iter().fold(String::new(), |a, s| a + "/" + s)).unwrap_or_default() }

/// `fileURLToPath(url)`
pub fn to_path(url: &str) -> Option<PathBuf> {
    let p = parse(url, None).ok().filter(|p| p.scheme == "file")?;
    let path = p.path.join("\\");
    let (b, mut o, mut i) = (path.as_bytes(), Vec::new(), 0);
    while i < b.len() {
        match (b[i], b.get(i + 1..i + 3).and_then(|h| std::str::from_utf8(h).ok()).and_then(|h| u8::from_str_radix(h, 16).ok())) { (b'%', Some(v)) => { o.push(v); i += 3; } (c, _) => { o.push(c); i += 1; } }
    }
    let path = String::from_utf8_lossy(&o).into_owned();
    Some(if p.host.is_empty() { path } else { format!("\\\\{}\\{path}", p.host) }.into())
}
