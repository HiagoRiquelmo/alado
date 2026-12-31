//! Compara os casos de plugin com o original (testes/motor/casos.cjs). uso: teste_plugins <saída> <testes/motor>
use alado::engine::plugin::host::eval_for_tests;
fn main() {
    let a: Vec<String> = std::env::args().collect();
    let read = |f: &str| std::fs::read_to_string(f).unwrap();
    let (cases, want): (serde_json::Value, Vec<String>) = (serde_json::from_str(&read(&format!("{}/casos.json", a[1]))).unwrap(), serde_json::from_str(&read(&format!("{}/casos-node.json", a[1]))).unwrap());
    let (scen, t) = (read(&format!("{}/cenario.js", a[2])), std::time::Instant::now());
    let mut bad = 0;
    for (i, c) in cases.as_array().unwrap().iter().enumerate() {
        let got = eval_for_tests(&format!("{scen};runCase(__host.PluginInstance,(i,f)=>{{Date.now=f}},{c})")).unwrap_or_else(|e| e);
        if got != want[i] {
            bad += 1;
            if bad <= 5 { let (g, w): (Vec<_>, Vec<_>) = (got.lines().collect(), want[i].lines().collect()); let k = (0..g.len().max(w.len())).find(|&k| g.get(k) != w.get(k)).unwrap(); println!("caso {i} {} linha {k}\n  original {:?}\n  rust     {:?}", c["k"], w.get(k), g.get(k)); }
        }
    }
    println!("{} casos, {bad} diferentes, {:?}", want.len(), t.elapsed());
    let file = format!("{}/lingua.js", a[1]);
    std::fs::write(&file, format!("export function Type() {{ return 'hid'; }}\nexport function Name() {{ return {}; }}", read(&format!("{}/linguagem.js", a[2])).trim())).unwrap();
    let meta = alado::engine::plugin::host::probe(&file, &serde_json::json!({})).unwrap().unwrap();
    let (g, w): (serde_json::Value, serde_json::Value) = (serde_json::from_str(meta["name"].as_str().unwrap()).unwrap(), serde_json::from_str(&read(&format!("{}/lingua-node.json", a[1]))).unwrap());
    for (k, v) in w.as_object().unwrap() { if g[k] != *v { println!("linguagem {k}\n  original {v}\n  rust     {}", g[k]); } else { println!("linguagem {k}: igual"); } }
}
