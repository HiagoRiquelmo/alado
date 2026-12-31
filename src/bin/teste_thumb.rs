//! uso: teste_thumb <pasta de saída> <arquivos...>
fn main() { let a: Vec<String> = std::env::args().collect(); alado::base::log::start(std::path::Path::new(&a[1])); for (i, f) in a[2..].iter().enumerate() { match alado::base::thumb::library(std::path::Path::new(f)) { Some(p) => std::fs::write(format!("{}/{i}-rust.png", a[1]), p).unwrap(), None => println!("sem miniatura: {f}") } } }
