//! Alado em Rust. A interface, os efeitos e os plugins são os mesmos arquivos do app original.
pub mod app;
pub mod base;
pub mod capture;
pub mod cooler;
pub mod engine;
pub mod smbus;
pub mod wallpaper;
/// A mesma versão do app original.
pub const VERSION: &str = env!("CARGO_PKG_VERSION");
