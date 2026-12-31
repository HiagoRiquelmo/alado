//! Regras do JavaScript que aparecem nos arquivos gravados e nos textos: números, conversões e JSON.stringify.
use serde_json::{Map, Value};

pub fn num(v: f64) -> Value {
    if !v.is_finite() { return Value::Null; }
    if v.fract() == 0.0 && v.abs() < 9_007_199_254_740_992.0 { return Value::from(v as i64); }
    Value::from(v)
}

/// `String(numero)`
pub fn num_str(v: f64) -> String {
    if v.is_nan() { return "NaN".into(); }
    if v.is_infinite() { return if v > 0.0 { "Infinity" } else { "-Infinity" }.into(); }
    if v == 0.0 { return "0".into(); }
    let sci = format!("{:e}", v.abs()); // dígitos mais curtos que voltam ao mesmo número, como no JS
    let (m, e) = sci.split_once('e').unwrap();
    let digits: String = m.chars().filter(|c| *c != '.').collect();
    let (k, n) = (digits.len() as i32, e.parse::<i32>().unwrap() + 1);
    let body = if k <= n && n <= 21 { format!("{digits}{}", "0".repeat((n - k) as usize)) }
        else if 0 < n && n <= 21 { format!("{}.{}", &digits[..n as usize], &digits[n as usize..]) }
        else if -6 < n && n <= 0 { format!("0.{}{digits}", "0".repeat((-n) as usize)) }
        else {
            let x = n - 1;
            let exp = format!("e{}{}", if x < 0 { '-' } else { '+' }, x.abs());
            if k == 1 { format!("{digits}{exp}") } else { format!("{}.{}{exp}", &digits[..1], &digits[1..]) }
        };
    if v < 0.0 { format!("-{body}") } else { body }
}

/// `Number(valor)`; None é undefined.
pub fn to_number(v: Option<&Value>) -> f64 {
    match v {
        None => f64::NAN,
        Some(Value::Null) => 0.0,
        Some(Value::Bool(b)) => f64::from(u8::from(*b)),
        Some(Value::Number(n)) => n.as_f64().unwrap_or(f64::NAN),
        Some(Value::String(s)) => str_number(s),
        Some(a @ Value::Array(_)) => str_number(&to_str(a)),
        Some(Value::Object(_)) => f64::NAN,
    }
}
fn str_number(s: &str) -> f64 {
    let t = s.trim_matches(|c: char| c.is_whitespace() || c == '\u{feff}');
    if t.is_empty() { return 0.0; }
    for (p, r) in [("0x", 16), ("0X", 16), ("0b", 2), ("0B", 2), ("0o", 8), ("0O", 8)] {
        if let Some(h) = t.strip_prefix(p) {
            if h.is_empty() || !h.chars().all(|c| c.is_digit(r)) { return f64::NAN; }
            return h.chars().fold(0.0, |a, c| a * f64::from(r) + f64::from(c.to_digit(r).unwrap()));
        }
    }
    match t { "Infinity" | "+Infinity" => return f64::INFINITY, "-Infinity" => return f64::NEG_INFINITY, _ => {} }
    if t.chars().all(|c| c.is_ascii_digit() || matches!(c, '.' | 'e' | 'E' | '+' | '-')) { t.parse().unwrap_or(f64::NAN) } else { f64::NAN }
}

/// `String(valor)`
pub fn to_str(v: &Value) -> String {
    match v {
        Value::Null => "null".into(),
        Value::Bool(b) => b.to_string(),
        Value::Number(n) => num_str(n.as_f64().unwrap_or(f64::NAN)),
        Value::String(s) => s.clone(),
        Value::Array(a) => a.iter().map(|x| if x.is_null() { String::new() } else { to_str(x) }).collect::<Vec<_>>().join(","),
        Value::Object(_) => "[object Object]".into(),
    }
}

/// `!!valor`; None é undefined.
pub fn truthy(v: Option<&Value>) -> bool {
    match v {
        None | Some(Value::Null) => false,
        Some(Value::Bool(b)) => *b,
        Some(Value::Number(n)) => n.as_f64().is_some_and(|x| x != 0.0 && !x.is_nan()),
        Some(Value::String(s)) => !s.is_empty(),
        _ => true,
    }
}

/// `Math.round`
pub fn round(v: f64) -> f64 {
    if !v.is_finite() { return v; }
    let f = v.floor();
    if v - f >= 0.5 { f + 1.0 } else { f }
}

/// Chaves na ordem do JavaScript: as que são índices vêm primeiro, em ordem numérica.
pub fn keys(m: &Map<String, Value>) -> Vec<&String> {
    let index = |k: &str| k.parse::<u32>().ok().filter(|n| *n != u32::MAX && n.to_string() == k);
    let mut ints: Vec<(u32, &String)> = m.keys().filter_map(|k| index(k).map(|n| (n, k))).collect();
    if ints.is_empty() { return m.keys().collect(); }
    ints.sort_by_key(|x| x.0);
    ints.into_iter().map(|x| x.1).chain(m.keys().filter(|k| index(k).is_none())).collect()
}

fn quote(s: &str, out: &mut String) {
    out.push('"');
    for c in s.chars() {
        match c {
            '"' => out.push_str("\\\""), '\\' => out.push_str("\\\\"),
            '\u{8}' => out.push_str("\\b"), '\u{c}' => out.push_str("\\f"),
            '\n' => out.push_str("\\n"), '\r' => out.push_str("\\r"), '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out.push('"');
}

/// `JSON.stringify(valor, null, indent)`
pub fn stringify(v: &Value, indent: usize) -> String { let mut s = String::new(); write(v, indent, 0, &mut s); s }
fn write(v: &Value, ind: usize, depth: usize, out: &mut String) {
    let line = |out: &mut String, d: usize| if ind > 0 { out.push('\n'); out.extend(std::iter::repeat_n(' ', ind * d)); };
    match v {
        Value::Null => out.push_str("null"),
        Value::Bool(b) => out.push_str(if *b { "true" } else { "false" }),
        Value::Number(n) => { let f = n.as_f64().unwrap_or(f64::NAN); out.push_str(&if f.is_finite() { num_str(f) } else { "null".into() }); }
        Value::String(s) => quote(s, out),
        Value::Array(a) if a.is_empty() => out.push_str("[]"),
        Value::Array(a) => {
            out.push('[');
            for (i, x) in a.iter().enumerate() { if i > 0 { out.push(','); } line(out, depth + 1); write(x, ind, depth + 1, out); }
            line(out, depth); out.push(']');
        }
        Value::Object(m) if m.is_empty() => out.push_str("{}"),
        Value::Object(m) => {
            out.push('{');
            for (i, k) in keys(m).into_iter().enumerate() {
                if i > 0 { out.push(','); }
                line(out, depth + 1); quote(k, out); out.push(':'); if ind > 0 { out.push(' '); }
                write(&m[k], ind, depth + 1, out);
            }
            line(out, depth); out.push('}');
        }
    }
}

/// `JSON.stringify(texto).slice(1, -1)`: como um caminho aparece dentro de um JSON.
pub fn escaped(s: &str) -> String { let mut o = String::new(); quote(s, &mut o); o[1..o.len() - 1].to_string() }
