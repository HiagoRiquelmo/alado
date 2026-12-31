//! Configurações (config.json) com gravação atrasada.
use super::{files, js, transform::Transform};
use serde_json::{json, Map, Value};
use std::{fs, io, path::{Path, PathBuf}, sync::{Arc, Condvar, Mutex, MutexGuard, Weak}, thread, time::{Duration, Instant}};

pub fn defaults() -> Value {
    let tr = Transform::from(&Value::Null).json();
    json!({
        "globalBrightness": 100,
        "activeEffect": "builtin:Basicos/Cor Solida.html",
        "canvasPaused": false,
        "effectParams": {}, "effectSpeed": {}, "presets": {}, "favorites": [], "playlists": [],
        "timer": { "intervalSec": 300, "active": false, "shuffle": false, "playlistId": null },
        "layouts": { "current": "Padrão", "list": { "Padrão": { "brightness": 100, "items": {} } } },
        "devices": {},
        "ui": { "showLeds": true, "showGrid": true, "view": "lighting", "lightingTab": "effects", "effectsTab": "discover", "theme": "preto", "themeFollow": false, "layoutCollapsed": [], "showVerse": true },
        "app": { "startWithWindows": true, "closeToTray": true, "gpu": false, "language": super::i18n::DEFAULT_LANG },
        "ram": { "enabled": false },
        "exploreSources": [], "featured": {}, "pluginFolders": [], "componentFolders": [], "effectFolders": [],
        "starterIds": {}, "starterRemoved": [],
        "profiles": { "list": [], "saved": null },
        "shortcuts": { "enabled": false, "keys": { "next": "Control+Alt+Right", "prev": "Control+Alt+Left", "brightUp": "Control+Alt+Up", "brightDown": "Control+Alt+Down", "allOff": "Control+Alt+End" } },
        "lightsOff": null, "virtualDevices": false, "wled": [], "screenPrevEffect": null,
        "wallpaper": { "enabled": false, "file": null, "fit": "cover", "pauseFullscreen": true, "pauseMaximized": false, "transform": tr.clone() },
        "cooler": { "enabled": true, "image": null, "brightness": 100, "fit": "cover", "transform": tr }
    })
}

/// Padrões + o que estava gravado. Valor de tipo diferente do padrão fica de fora; padrão null aceita qualquer coisa.
fn merge(base: Value, extra: &Value) -> Value {
    match (base, extra) {
        (Value::Null, e) => e.clone(),
        (Value::Array(b), e) => if e.is_array() { e.clone() } else { Value::Array(b) },
        (Value::Object(mut b), Value::Object(e)) => {
            for (k, v) in e { let m = match b.get_mut(k) { Some(x) => merge(x.take(), v), None => v.clone() }; b.insert(k.clone(), m); }
            Value::Object(b)
        }
        (b @ Value::Bool(_), e @ Value::Bool(_)) | (b @ Value::Number(_), e @ Value::Number(_)) | (b @ Value::String(_), e @ Value::String(_)) => { drop(b); e.clone() }
        (b, _) => b,
    }
}

/// Arquivo em uso por um instante (antivírus, cópia de segurança) não é arquivo estragado: tenta de novo por ~3 s.
fn read_config(file: &Path) -> io::Result<String> {
    let mut tries = 0;
    loop {
        match files::read_text(file) {
            Err(e) if tries < 60 && matches!(e.raw_os_error(), Some(5 | 32 | 33)) => { tries += 1; thread::sleep(Duration::from_millis(50)); }
            r => return r,
        }
    }
}

struct Inner { file: PathBuf, data: Value, unread: bool, due: Option<Instant> }
struct Shared { inner: Mutex<Inner>, wake: Condvar }
#[derive(Clone)]
pub struct Store(Arc<Shared>);

impl Inner {
    /// O que não deu para ler é guardado antes de ser substituído. Ainda em uso: erro, e a gravação fica para depois.
    fn keep_unread(&mut self) -> io::Result<()> {
        if self.unread {
            if self.file.exists() { fs::copy(&self.file, files::with_suffix(&self.file, ".corrompido"))?; }
            self.unread = false;
        }
        Ok(())
    }
    fn save(&mut self) -> io::Result<()> {
        self.due = None;
        if let Some(d) = self.file.parent() { fs::create_dir_all(d)?; }
        self.keep_unread()?;
        files::write_json(&self.file, &self.data, 1)
    }
}

impl Store {
    pub fn open(dir: &Path) -> Self {
        let file = dir.join("config.json");
        let mut inner = Inner { data: defaults(), file, unread: false, due: None };
        let saved = if inner.file.exists() {
            read_config(&inner.file).map_err(|e| e.to_string()).and_then(|t| serde_json::from_str::<Value>(&t).map_err(|e| e.to_string()))
        } else { Ok(json!({})) };
        match saved {
            Ok(saved) => {
                inner.data = merge(defaults(), &saved);
                // o layout "Padrão" só existe para quem não tem nenhum: excluído pela pessoa, não volta ao reabrir o app
                if let Some(list) = inner.data["layouts"]["list"].as_object_mut() {
                    if list.len() > 1 && !js::truthy(saved.pointer("/layouts/list/Padrão")) { list.shift_remove("Padrão"); }
                }
            }
            Err(e) => {
                inner.unread = true;
                let _ = inner.keep_unread();
                crate::error!("Falha ao ler config, usando padrões: {e}");
            }
        }
        let shared = Arc::new(Shared { inner: Mutex::new(inner), wake: Condvar::new() });
        let weak = Arc::downgrade(&shared);
        let _ = thread::Builder::new().name("config".into()).stack_size(256 * 1024).spawn(move || saver(weak));
        Store(shared)
    }

    fn lock(&self) -> MutexGuard<'_, Inner> { self.0.inner.lock().unwrap_or_else(|e| e.into_inner()) }
    pub fn all(&self) -> Value { self.lock().data.clone() }

    /// Valor em "a.b.c"; None se não existir.
    pub fn get(&self, path: &str) -> Option<Value> {
        let g = self.lock();
        path.split('.').try_fold(&g.data, |o, k| match o { Value::Object(m) => m.get(k), Value::Array(a) => k.parse::<usize>().ok().and_then(|i| a.get(i)), _ => None }).cloned()
    }
    pub fn flag(&self, path: &str) -> bool { js::truthy(self.get(path).as_ref()) }
    pub fn text(&self, path: &str) -> String { self.get(path).and_then(|v| v.as_str().map(String::from)).unwrap_or_default() }

    /// Muda "a.b.c" (None apaga) e agenda a gravação.
    pub fn set(&self, path: &str, value: Option<Value>) {
        let mut g = self.lock();
        let mut o = &mut g.data;
        let (parents, last) = path.rsplit_once('.').map_or(("", path), |(a, b)| (a, b));
        for k in parents.split('.').filter(|_| !parents.is_empty()) {
            let Some(next) = child(o, k) else { return };
            if !next.is_object() && !next.is_array() { *next = Value::Object(Map::new()); }
            o = next;
        }
        match (o, value) {
            (Value::Object(m), Some(v)) => { m.insert(last.into(), v); }
            (Value::Object(m), None) => { m.shift_remove(last); }
            (a @ Value::Array(_), Some(v)) => if let Some(x) = child(a, last) { *x = v; },
            (Value::Array(a), None) => if let Some(x) = last.parse::<usize>().ok().and_then(|i| a.get_mut(i)) { *x = Value::Null; },
            _ => return,
        }
        g.due = Some(Instant::now() + Duration::from_millis(400));
        drop(g);
        self.0.wake.notify_one();
    }
    pub fn save_now(&self) -> io::Result<()> { self.lock().save() }
}

fn child<'a>(o: &'a mut Value, k: &str) -> Option<&'a mut Value> {
    match o {
        Value::Object(m) => Some(m.entry(k).or_insert(Value::Null)),
        Value::Array(a) => { let i = k.parse::<usize>().ok().filter(|i| *i < 100_000)?; if a.len() <= i { a.resize(i + 1, Value::Null); } a.get_mut(i) }
        _ => None,
    }
}

/// Grava 400 ms depois da última mudança. Disco cheio ou arquivo em uso: os ajustes seguem na memória e tenta de novo.
fn saver(weak: Weak<Shared>) {
    while let Some(s) = weak.upgrade() {
        let g = s.inner.lock().unwrap_or_else(|e| e.into_inner());
        let wait = g.due.map_or(Duration::from_secs(2), |d| d.saturating_duration_since(Instant::now()).min(Duration::from_secs(2)));
        let (mut g, _) = s.wake.wait_timeout(g, wait).unwrap_or_else(|e| e.into_inner());
        if g.due.is_some_and(|d| d <= Instant::now()) {
            if let Err(e) = g.save() {
                g.due = Some(Instant::now() + Duration::from_millis(5400));
                drop(g);
                crate::error!("Falha ao salvar a configuração: {e}");
            }
        }
    }
}
