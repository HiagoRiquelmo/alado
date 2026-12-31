//! Roda um plugin de aparelho no QuickJS e liga a API "device" (host.js) ao USB, ao disco e ao log.
use super::io::{self, Io};
use crate::{base::{collate, files}, engine::{hid::{Api, Endpoint}, Logs, Out}};
use rquickjs::{context::EvalOptions, function::Opt, runtime::Runtime, CatchResultExt, CaughtError, Context, Ctx, Exception, Function, Object, Persistent, TypedArray, Value as Js};
use serde_json::{json, Map, Value};
use std::{cell::{Cell, RefCell}, path::{Path, PathBuf}, rc::Rc, sync::{Arc, Mutex}, time::{Duration, Instant}};

/// O que os plugins guardam entre uma abertura do app e outra (device.memory), por aparelho.
pub struct Memory { file: Option<PathBuf>, all: Map<String, Value> }
impl Memory {
    pub fn open(file: Option<PathBuf>) -> Self {
        let all = file.as_deref().and_then(|f| files::read_text(f).ok()).and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default();
        Self { file, all }
    }
    fn get(&self, id: &str, key: &str) -> Option<String> { self.all.get(id)?.get(key).map(|v| crate::base::js::stringify(v, 0)) }
    fn set(&mut self, id: &str, key: &str, json: &str) {
        let Ok(v) = serde_json::from_str::<Value>(json) else { return };
        if self.all.get(id).and_then(|m| m.get(key)) == Some(&v) { return; }
        if !self.all.get(id).is_some_and(Value::is_object) { self.all.insert(id.into(), json!({})); }
        self.all[id][key] = v;
        if let Some(f) = &self.file {
            if let Err(e) = std::fs::write(f, crate::base::js::stringify(&Value::Object(self.all.clone()), 0)) { crate::error!("[engine] plugin-memory: {e}"); }
        }
    }
}

/// `path.resolve` do Node para caminhos do Windows já com unidade.
pub fn normalize(p: &str) -> String {
    let p = p.replace('/', "\\");
    let (root, rest) = if p.starts_with("\\\\") { ("\\\\".to_string(), &p[2..]) } else if p.get(1..3) == Some(":\\") { (p[..3].to_string(), &p[3..]) } else { (String::new(), &p[..]) };
    let mut out: Vec<&str> = vec![];
    for s in rest.split('\\') { match s { "" | "." => {} ".." => { out.pop(); } s => out.push(s) } }
    root + &out.join("\\")
}

/// Erro de um plugin: mensagem (tela) e texto com a pilha (log).
#[derive(Clone, Debug)]
pub struct Failure { pub message: String, pub stack: String }
impl Failure {
    fn from_json(s: &str) -> Self {
        let v: Value = serde_json::from_str(s).unwrap_or_default();
        let g = |k: &str| v[k].as_str().unwrap_or_default().to_string();
        Self { message: g("m"), stack: g("s") }
    }
    pub fn plain(m: String) -> Self { Self { stack: m.clone(), message: m } }
}

/// Ligações de um plugin com o app. Sem `io`, o plugin roda só para ler os dados dele (ou é virtual).
#[derive(Default)]
struct Links { io: Option<Rc<RefCell<Io>>>, log: Option<Rc<dyn Fn(&str, Option<String>)>>, memory: Option<(String, Arc<Mutex<Memory>>)> }
struct Shared { deadline: Cell<Option<Instant>>, timed_out: Cell<Option<u32>>, next_timer: Cell<f64>, rate: Cell<f64>, t0: Instant }

/// Um plugin carregado: motor JavaScript próprio (um por aparelho).
pub struct Script { shared: Rc<Shared>, api: Option<Persistent<Object<'static>>>, ctx: Context, rt: Runtime }
impl Drop for Script { fn drop(&mut self) { self.api = None; } } // antes do contexto e do motor

type R<T> = rquickjs::Result<T>;
fn eval<'js>(ctx: &Ctx<'js>, code: String, name: &str) -> R<Js<'js>> {
    let mut o = EvalOptions::default();
    o.strict = false;
    o.filename = Some(name.into());
    ctx.eval_with_options(code, o)
}
fn bytes(a: &TypedArray<'_, u8>) -> Vec<u8> { unsafe { a.as_bytes() }.unwrap_or_default().to_vec() } // copiado antes de o JavaScript rodar de novo
fn array<'js>(ctx: Ctx<'js>, b: Option<Vec<u8>>) -> R<Js<'js>> { match b { Some(b) => Ok(TypedArray::<u8>::new_copy(ctx, b)?.into_value()), None => Ok(Js::new_null(ctx)) } }
fn throw(ctx: &Ctx<'_>, m: String) -> rquickjs::Error { Exception::throw_message(ctx, &m) }
// as duas fecham o tempo de vida das funções que devolvem valores do JavaScript
fn eval_fn<F>(f: F) -> F where F: for<'js> Fn(Ctx<'js>, String, String, u32) -> R<Js<'js>> { f }
fn str_fn<F>(f: F) -> F where F: for<'js> Fn(Ctx<'js>, String) -> R<Js<'js>> { f }
fn read_fn<F>(f: F) -> F where F: for<'js> Fn(Ctx<'js>, i32) -> R<Js<'js>> { f }
fn feature_fn<F>(f: F) -> F where F: for<'js> Fn(Ctx<'js>, f64, f64) -> R<Js<'js>> { f }
fn reply_fn<F>(f: F) -> F where F: for<'js> Fn(Ctx<'js>, TypedArray<'js, u8>, f64) -> R<Js<'js>> { f }
fn decode_fn<F>(f: F) -> F where F: for<'js> Fn(Ctx<'js>, TypedArray<'js, u8>, String) -> R<Js<'js>> { f }

fn natives<'js>(ctx: &Ctx<'js>, sh: &Rc<Shared>, links: Links) -> R<Object<'js>> {
    let n = Object::new(ctx.clone())?;
    macro_rules! def { ($name:literal, $f:expr) => { n.set($name, Function::new(ctx.clone(), $f)?)?; } }
    def!("readFile", |ctx: Ctx<'_>, p: String| files::read_text(Path::new(&p)).map_err(|e| throw(&ctx, if e.kind() == std::io::ErrorKind::NotFound { format!("ENOENT: no such file or directory, open '{p}'") } else { format!("{e}, open '{p}'") })));
    def!("resolve", |file: String, spec: String| {
        let full = normalize(&format!("{}\\..\\{spec}", normalize(&file)));
        if !Path::new(&full).exists() && Path::new(&format!("{full}.js")).exists() { full + ".js" } else { full }
    });
    def!("stem", |file: String| { let b = files::base_name(&file); b.strip_suffix(".js").map(String::from).unwrap_or(b) });
    let s = sh.clone();
    def!("evalScript", eval_fn(move |ctx, code, file, ms| {
        let (old, new) = (s.deadline.get(), Instant::now() + Duration::from_millis(ms.into()));
        s.deadline.set(Some(old.map_or(new, |o| o.min(new))));
        let r = eval(&ctx, code, &file);
        if r.is_err() && Instant::now() >= new { s.timed_out.set(Some(ms)); }
        s.deadline.set(old);
        r
    }));
    let s = sh.clone(); def!("now", move || s.t0.elapsed().as_secs_f64() * 1000.0);
    let s = sh.clone(); def!("nextTimer", move |at: f64| s.next_timer.set(at));
    let s = sh.clone(); def!("rate", move |fps: f64| s.rate.set(fps));
    def!("sleep", io::sleep);
    def!("compare", |a: String, b: String, locale: String, sensitivity: String, numeric: bool, ignore_punctuation: bool, Opt(case_first): Opt<String>|
        collate::compare(&a, &b, &collate::Options { locale, sensitivity, numeric, ignore_punctuation, case_first: case_first.unwrap_or_default() }));
    def!("utf8", str_fn(|ctx, s| array(ctx, Some(s.into_bytes()))));
    def!("decode", decode_fn(|ctx, b, enc| {
        let b = &bytes(&b)[..];
        const W1252: &str = "€\u{81}‚ƒ„…†‡ˆ‰Š‹Œ\u{8d}Ž\u{8f}\u{90}‘’“”•–—˜™š›œ\u{9d}žŸ";
        let (s, bad) = match enc.as_str() {
            "utf-8" => match std::str::from_utf8(b) { Ok(s) => (s.to_string(), false), Err(_) => (String::from_utf8_lossy(b).into_owned(), true) },
            "utf-16le" => {
                let u: Vec<u16> = b.chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect();
                let mut s = String::from_utf16_lossy(&u);
                let odd = b.len() % 2 == 1;
                if odd { s.push('\u{fffd}'); }
                (s, odd || String::from_utf16(&u).is_err())
            }
            _ => (b.iter().map(|&c| if (0x80..0xa0).contains(&c) { W1252.chars().nth(c as usize - 0x80).unwrap() } else { c as char }).collect(), false),
        };
        let a = rquickjs::Array::new(ctx)?;
        a.set(0, s)?; a.set(1, bad)?;
        Ok(a.into_value())
    }));
    let log = links.log;
    def!("log", move |level: Opt<String>, msg: Opt<String>| if let Some(l) = &log { l(level.0.as_deref().unwrap_or("undefined"), msg.0) });
    if let Some((id, mem)) = links.memory {
        let (i, m) = (id.clone(), mem.clone());
        def!("memoryGet", move |k: String| m.lock().unwrap_or_else(|e| e.into_inner()).get(&i, &k));
        def!("memorySet", move |k: String, v: String| mem.lock().unwrap_or_else(|e| e.into_inner()).set(&id, &k, &v));
    }
    let Some(io) = links.io else { return Ok(n) };
    let i = io.clone(); def!("write", move |b: TypedArray<'_, u8>| i.borrow_mut().write(bytes(&b)));
    let i = io.clone(); def!("writeReply", reply_fn(move |ctx, b, ms| { let r = i.borrow_mut().write_reply(bytes(&b), ms as i32); array(ctx, r) }));
    let i = io.clone(); def!("read", read_fn(move |ctx, ms| { let r = i.borrow_mut().read(ms); array(ctx, r) }));
    let i = io.clone(); def!("sendFeature", move |b: TypedArray<'_, u8>| i.borrow_mut().send_feature(bytes(&b)));
    let i = io.clone(); def!("getFeature", feature_fn(move |ctx, id, len| { let r = i.borrow_mut().get_feature(id as i64 as u8, len as i64); array(ctx, r) }));
    let i = io.clone(); def!("pause", move |ms: f64| i.borrow_mut().pause(ms));
    def!("open", move |p: String| io.borrow_mut().set_endpoint(&p));
    Ok(n)
}

impl Script {
    fn new(links: Links) -> Result<Self, Failure> {
        let bad = |e: rquickjs::Error| Failure::plain(format!("QuickJS: {e}"));
        let rt = Runtime::new().map_err(bad)?;
        rt.set_max_stack_size(4 << 20);
        let ctx = Context::full(&rt).map_err(bad)?;
        let shared = Rc::new(Shared { deadline: Cell::new(None), timed_out: Cell::new(None), next_timer: Cell::new(-1.0), rate: Cell::new(30.0), t0: Instant::now() });
        let s = shared.clone();
        rt.set_interrupt_handler(Some(Box::new(move || s.deadline.get().is_some_and(|d| Instant::now() >= d))));
        let api = ctx.with(|ctx| -> R<_> {
            let f = eval(&ctx, include_str!("host.js").into(), "host.js")?.get::<Function>()?;
            let api: Object = f.call((natives(&ctx, &shared, links)?,))?;
            Ok(Persistent::save(&ctx, api))
        }).map_err(bad)?;
        Ok(Self { shared, api: Some(api), ctx, rt })
    }
    /// Chama uma função do host.js e roda as promessas que ficaram prontas.
    fn call<T>(&self, name: &str, f: impl for<'js> FnOnce(&Ctx<'js>, &Object<'js>, Function<'js>) -> R<T>) -> Result<T, Failure> {
        let r = self.ctx.with(|ctx| {
            let api = self.api.clone().unwrap().restore(&ctx).unwrap();
            api.get::<_, Function>(name).and_then(|func| f(&ctx, &api, func)).catch(&ctx).map_err(|e| match e {
                _ if self.shared.timed_out.get().is_some() => Failure::plain(format!("Script execution timed out after {}ms", self.shared.timed_out.take().unwrap())),
                CaughtError::Exception(x) => { let m = x.message().unwrap_or_default(); Failure { stack: format!("Error: {m}\n{}", x.stack().unwrap_or_default()), message: m } }
                e => Failure::plain(e.to_string()),
            })
        });
        if self.rt.is_job_pending() { self.ctx.with(|ctx| while ctx.drain_jobs().is_err() { let _ = ctx.catch(); }); }
        r
    }
    /// Função que devolve null ou o erro em JSON.
    fn attempt(&self, name: &str, f: impl for<'js> FnOnce(&Ctx<'js>, &Object<'js>, Function<'js>) -> R<Option<String>>) -> Result<(), Failure> {
        match self.call(name, f)? { None => Ok(()), Some(e) => Err(Failure::from_json(&e)) }
    }
}

/// Lê os dados de um plugin, sem aparelho. Ok(None): o arquivo não é um plugin.
pub fn probe(file: &str, system: &Value) -> Result<Option<Value>, String> {
    let text = files::read_text(Path::new(file)).map_err(|e| e.to_string())?;
    let s = Script::new(Links::default()).map_err(|e| e.message)?;
    if !s.call("isPlugin", |_, _, f| f.call::<_, bool>((text,))).map_err(|e| e.message)? { return Ok(None); }
    let r: String = s.call("probe", |_, _, f| f.call((file, system.to_string()))).map_err(|e| e.message)?;
    serde_json::from_str(&r).map(Some).map_err(|e| e.to_string())
}
/// Interface que o plugin aceita (export Validate) ou a primeira; None se nenhuma servir.
pub fn choose(file: &str, eps: &[Endpoint], system: &Value) -> Result<Option<usize>, String> {
    let s = Script::new(Links::default()).map_err(|e| e.message)?;
    let list = Value::Array(eps.iter().map(Endpoint::json).collect()).to_string();
    let i: i32 = s.call("choose", |_, _, f| f.call((file, list, system.to_string()))).map_err(|e| e.message)?;
    Ok(usize::try_from(i).ok())
}
/// Só para os testes: roda um texto JavaScript com o host.js carregado em `__host`.
pub fn eval_for_tests(code: &str) -> Result<String, String> {
    let s = Script::new(Links::default()).map_err(|e| e.message)?;
    s.call("probe", |ctx, api, _| { ctx.globals().set("__host", api.clone())?; eval(ctx, code.into(), "teste.js")?.get::<String>() }).map_err(|e| e.stack)
}

/// Quadro de cores de um aparelho, como a janela manda.
#[derive(PartialEq, Clone, Default, Debug)]
pub struct Grid { pub w: u32, pub h: u32, pub data: Vec<u8> }
#[derive(PartialEq, Clone, Default, Debug)]
pub struct Frame { pub device: Option<Grid>, pub subs: Vec<(String, Grid)>, pub channels: Vec<(String, Vec<u8>)> }
fn grid<'js>(ctx: &Ctx<'js>, g: &Grid) -> R<Object<'js>> {
    let o = Object::new(ctx.clone())?;
    o.set("w", g.w)?; o.set("h", g.h)?; o.set("data", TypedArray::<u8>::new_copy(ctx.clone(), &g.data)?)?;
    Ok(o)
}

/// Tudo que é preciso para ligar um aparelho.
#[derive(Clone)]
pub struct Setup { pub file: String, pub is_virtual: bool, pub endpoint: Value, pub endpoints: Vec<Endpoint>, pub system: Arc<Value>, pub params: Value, pub memory: Arc<Mutex<Memory>> }
/// O que a janela precisa saber de um aparelho.
#[derive(Clone, Default, Debug)]
pub struct Snapshot { pub descriptor: Value, pub hardware_save: Value }
/// Resultado de um quadro.
#[derive(Default)]
pub struct Rendered { pub error: Option<String>, pub back: bool, pub failures: u32, pub changed: Option<Snapshot>, pub rate: f64 }

/// Um aparelho, na thread dele.
pub struct Host { id: String, api: Arc<dyn Api>, out: Out, script: Option<Script>, io: Option<Rc<RefCell<Io>>>, logs: Rc<RefCell<Logs>>, is_virtual: bool }
impl Host {
    pub fn new(id: String, api: Arc<dyn Api>, out: Out, logs: Logs) -> Self { Self { id, api, out, script: None, io: None, logs: Rc::new(RefCell::new(logs)), is_virtual: false } }
    pub fn has_script(&self) -> bool { self.script.is_some() }
    pub fn log(&self, level: &str, msg: &str) { self.logs.borrow().add(&self.out, &self.id, level, Some(msg.into())); }
    /// Conexão nova com o aparelho e plugin iniciado do zero. Devolve o log do plugin novo.
    pub fn start(&mut self, s: Setup) -> (Logs, Result<(), Failure>) {
        self.close();
        self.is_virtual = s.is_virtual;
        let r = self.start_inner(&s);
        if let Err(e) = &r { self.log("error", &format!("Initialize falhou: {}", e.stack)); }
        (self.logs.borrow().clone(), r)
    }
    fn start_inner(&mut self, s: &Setup) -> Result<(), Failure> {
        if !s.is_virtual {
            let (logs, out, id) = (self.logs.clone(), self.out.clone(), self.id.clone());
            let log = Rc::new(move |level: &str, msg: String| logs.borrow().add(&out, &id, level, Some(msg)));
            self.io = Some(Rc::new(RefCell::new(Io::new(self.api.clone(), s.endpoint["path"].as_str().unwrap_or_default(), log).map_err(Failure::plain)?)));
        }
        // o log do plugin novo só passa a valer se ele carregar
        let logs = Logs::default();
        let (l, out, id) = (logs.clone(), self.out.clone(), self.id.clone());
        let script = Script::new(Links { io: self.io.clone(), memory: Some((self.id.clone(), s.memory.clone())), log: Some(Rc::new(move |level, msg| l.add(&out, &id, level, msg))) })?;
        let eps = Value::Array(s.endpoints.iter().map(Endpoint::json).collect()).to_string();
        script.attempt("create", |_, _, f| f.call((s.file.as_str(), s.is_virtual, s.endpoint.to_string(), eps, s.system.to_string(), s.params.to_string())))?;
        self.script = Some(script);
        *self.logs.borrow_mut() = logs;
        self.script.as_ref().unwrap().attempt("init", |_, _, f| f.call(()))
    }
    pub fn close(&mut self) { if let Some(io) = self.io.take() { io.borrow_mut().close(); } }
    pub fn unload(&mut self) { self.script = None; }
    pub fn shutdown(&self, suspending: bool) { if let Some(s) = &self.script { if let Err(e) = s.call("shutdown", |_, _, f| f.call::<_, ()>((suspending,))) { self.log("error", &format!("Shutdown: {}", e.message)); } } }
    pub fn render(&self, frame: Option<&Frame>) -> Rendered {
        let Some(s) = &self.script else { return Rendered::default() };
        let r = s.call("frame", |ctx, _, f| {
            let Some(fr) = frame else { return Ok(()) };
            let (o, subs, chans) = (Object::new(ctx.clone())?, Object::new(ctx.clone())?, Object::new(ctx.clone())?);
            match &fr.device { Some(g) => o.set("device", grid(ctx, g)?)?, None => o.set("device", Js::new_null(ctx.clone()))? }
            for (k, g) in &fr.subs { subs.set(k.as_str(), grid(ctx, g)?)?; }
            for (k, b) in &fr.channels { chans.set(k.as_str(), TypedArray::<u8>::new_copy(ctx.clone(), b)?)?; }
            o.set("subs", subs)?; o.set("channels", chans)?;
            f.call::<_, ()>((o,))
        });
        if let Some(io) = &self.io { io.borrow_mut().begin_frame(); }
        let r = r.and_then(|_| s.attempt("render", |_, _, f| f.call(())));
        let sent = self.io.as_ref().and_then(|io| io.borrow_mut().end_frame()).unwrap_or_default();
        let changed = self.take_dirty().then(|| self.snapshot());
        Rendered { error: r.err().map(|e| e.message), back: sent.back, failures: self.io.as_ref().map_or(0, |i| i.borrow().failures), changed, rate: s.shared.rate.get() }
    }
    fn take_dirty(&self) -> bool { self.script.as_ref().is_some_and(|s| s.call("takeDirty", |_, _, f| f.call(())).unwrap_or(false)) }
    /// O que mudou até aqui conta como entregue à janela.
    pub fn delivered(&self) { self.take_dirty(); }
    pub fn snapshot(&self) -> Snapshot {
        let none = || Snapshot { descriptor: Value::Null, hardware_save: json!({ "supported": false, "reason": "plugin" }) };
        let Some(s) = &self.script else { return none() };
        match s.call("snapshot", |_, _, f| f.call::<_, String>((self.is_virtual,))).map_err(|e| e.message).and_then(|t| serde_json::from_str::<Value>(&t).map_err(|e| e.to_string())) {
            Ok(mut v) => Snapshot { descriptor: v["descriptor"].take(), hardware_save: v["hardwareSave"].take() },
            Err(e) => { self.log("error", &e); none() }
        }
    }
    pub fn set_param(&self, name: &str, value: Option<&Value>) {
        let Some(s) = &self.script else { return };
        if let Err(e) = s.attempt("setParam", |_, _, f| f.call((name, value.map(Value::to_string)))) { self.log("error", &e.message); }
    }
    /// Quantas saídas piscam.
    pub fn pulse(&self, channel: Option<&str>) -> usize { self.script.as_ref().map_or(0, |s| s.call("pulse", |_, _, f| f.call((channel,))).unwrap_or(0)) }
    pub fn pulse_end(&self) { if let Some(s) = &self.script { let _ = s.call("pulseEnd", |_, _, f| f.call::<_, ()>(())); } }
    pub fn save(&self, mode: &str) -> Result<Value, String> {
        let s = self.script.as_ref().ok_or("")?;
        let v: Value = serde_json::from_str(&s.call("save", |_, _, f| f.call::<_, String>((mode,))).map_err(|e| e.message)?).map_err(|e| e.to_string())?;
        match v.get("e") { Some(e) => Err(e.as_str().unwrap_or_default().into()), None => Ok(v["r"].clone()) }
    }
    /// Quanto falta para o próximo setTimeout do plugin.
    pub fn next_timer(&self) -> Option<Duration> {
        let s = self.script.as_ref()?;
        let at = s.shared.next_timer.get();
        (at >= 0.0).then(|| Duration::from_secs_f64((at / 1000.0 - s.shared.t0.elapsed().as_secs_f64()).max(0.0)))
    }
    pub fn run_timers(&self) {
        let Some(s) = &self.script else { return };
        let (logs, out, id) = (self.logs.clone(), self.out.clone(), self.id.clone());
        let r = s.call("runTimers", |ctx, _, f| f.call::<_, ()>((Function::new(ctx.clone(), move |e: Object<'_>| logs.borrow().add(&out, &id, "error", Some(format!("Timer: {}", e.get::<_, String>("message").unwrap_or_default()))))?,)));
        if let Err(e) = r { self.log("error", &format!("Timer: {}", e.message)); }
    }
}
