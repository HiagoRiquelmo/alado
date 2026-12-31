//! Alado. O mesmo executável serve de app e, com --smbus-helper, de auxiliar elevado das memórias.
#![windows_subsystem = "windows"]
fn main() { std::process::exit(alado::app::start::run()) }
