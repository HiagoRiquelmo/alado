//! Perfis por programa: "abriu o jogo X, toca o efeito Y; fechou, volta o que estava". Aqui só se decide qual perfil vale;
//! quem troca o efeito é a janela. Sem perfil cadastrado nada roda, e nada é conferido por tempo: troca de janela da frente
//! e fim de programa são avisos do Windows.
use super::core::App;
use crate::base::{files, js, process::{self, Watch}};
use serde_json::Value;
use std::collections::HashMap;

struct Active { id: String, pid: u32, open: bool }
#[derive(Default)]
pub struct Profiles { active: Vec<Active>, top: Value, key: Option<Option<String>>, watches: HashMap<u32, Watch>, on: bool, timer: Option<u64> }
impl Profiles { pub fn current(&self) -> Value { self.top.clone() } }
fn s<'a>(p: &'a Value, k: &str) -> &'a str { p[k].as_str().unwrap_or("") }

impl App {
    fn profile_list(&self) -> Vec<Value> {
        self.store.get("profiles.list").and_then(|v| v.as_array().cloned()).unwrap_or_default().into_iter()
            .filter(|p| ["id", "exe", "effect"].iter().all(|k| js::truthy(p.get(*k))) && matches!(s(p, "rule"), "open" | "focus")).collect()
    }
    /// A lista mudou (ou o app abriu): liga ou desliga o que for preciso e reavalia.
    pub fn profiles_refresh(&mut self) {
        if self.profile_list().is_empty() { return self.profiles_teardown(); }
        if !self.profiles.on { self.profiles.on = true; self.ui.run(|w| w.watch_foreground(true)); }
        self.evaluate();
    }
    pub fn foreground_changed(&mut self) { if self.profiles.on { self.evaluate_in(120); } }
    fn evaluate_in(&mut self, ms: u64) {
        if let Some(t) = self.profiles.timer.take() { self.cancel(t); }
        self.profiles.timer = Some(self.after(ms, |a| { a.profiles.timer = None; if a.profiles.on { a.evaluate(); } }));
    }
    fn evaluate(&mut self) {
        let list = self.profile_list();
        let (front, exe) = process::foreground();
        let exe = exe.unwrap_or_default().to_lowercase();
        let running = if list.iter().any(|p| s(p, "rule") == "open") { process::list() } else { vec![] };
        let mut wanted: Vec<(String, u32)> = vec![];
        for p in &list {
            let want = s(p, "exe").to_lowercase();
            let pid = if s(p, "rule") == "focus" { (!exe.is_empty() && want == exe).then_some(front) } else {
                // o nome filtra (barato); o caminho completo confirma
                let name = files::base_name(&want);
                let name = name.strip_suffix(".exe").unwrap_or(&name);
                running.iter().find(|x| x.2 == name && process::exe_of(x.0).is_some_and(|e| e.to_lowercase() == want)).map(|x| x.0)
            };
            if let Some(pid) = pid { match wanted.iter_mut().find(|w| w.0 == s(p, "id")) { Some(w) => w.1 = pid, None => wanted.push((s(p, "id").into(), pid)) } }
        }
        // sai quem não vale mais; quem continua mantém o lugar na pilha
        let st = &mut self.profiles;
        st.active.retain(|a| wanted.iter().any(|w| w.0 == a.id && w.1 == a.pid));
        let keep: Vec<u32> = st.active.iter().filter(|a| a.open).map(|a| a.pid).collect();
        st.watches.retain(|pid, _| keep.contains(pid));
        // entra quem é novo; o da janela da frente por último, porque é o que a pessoa acabou de abrir
        let mut fresh: Vec<_> = wanted.into_iter().filter(|w| !st.active.iter().any(|a| a.id == w.0)).collect();
        fresh.sort_by_key(|w| w.1 == front);
        for (id, pid) in fresh {
            let open = list.iter().any(|p| s(p, "id") == id && s(p, "rule") == "open");
            if open && !st.watches.contains_key(&pid) {
                let tx = self.tx.clone();
                let Some(w) = Watch::new(pid, move || tx.run(|a| if a.profiles.on { a.evaluate_in(50) })) else { continue }; // já fechou
                st.watches.insert(pid, w);
            }
            st.active.push(Active { id, pid, open });
        }
        let top = st.active.last().and_then(|t| list.iter().find(|p| s(p, "id") == t.id)).cloned().unwrap_or_default();
        let key = (!top.is_null()).then(|| top.to_string());
        if st.key.as_ref() != Some(&key) { st.key = Some(key); st.top = top.clone(); self.ui.emit("profiles:active", top); }
    }
    pub fn profiles_teardown(&mut self) {
        if let Some(t) = self.profiles.timer.take() { self.cancel(t); }
        if std::mem::take(&mut self.profiles.on) { self.ui.run(|w| w.watch_foreground(false)); }
        let st = &mut self.profiles;
        st.watches.clear();
        st.active.clear();
        if matches!(st.key, Some(Some(_))) { st.top = Value::Null; self.ui.emit("profiles:active", Value::Null); }
        self.profiles.key = Some(None);
    }
}
