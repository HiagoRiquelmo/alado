use std::{env, fs, path::PathBuf, process::Command};
fn main() {
    // hidapi 0.15.0: a mesma biblioteca (e versão) que o node-hid do Alado original compila.
    println!("cargo:rerun-if-changed=vendor/hidapi");
    cc::Build::new().file("vendor/hidapi/hid.c").include("vendor/hidapi").warnings(false).compile("hidapi");
    resources();
    // Windows "N" não tem o Media Foundation: com a carga adiada o app abre, e o vídeo toca pela WebView2 (wallpaper/video.rs)
    println!("cargo:rustc-link-lib=delayimp");
    for a in ["/DELAYLOAD:mfplat.dll", "/DELAYLOAD:mfreadwrite.dll"] { println!("cargo:rustc-link-arg-bin=alado={a}"); }
}
/// Ícone, versão e manifesto do Alado, com o compilador de recursos do Windows SDK.
fn resources() {
    let (root, out) = (PathBuf::from(env::var("CARGO_MANIFEST_DIR").unwrap()), PathBuf::from(env::var("OUT_DIR").unwrap()));
    let (icon, manifest) = (root.join("ui/build/icon.ico"), root.join("instalador/alado.manifest"));
    for f in [&icon, &manifest] { println!("cargo:rerun-if-changed={}", f.display()); }
    let v = env::var("CARGO_PKG_VERSION").unwrap();
    let n = v.replace('.', ",");
    let p = |f: &PathBuf| f.display().to_string().replace('\\', "/");
    let rc = format!(r#"1 ICON "{}"
1 24 "{}"
1 VERSIONINFO FILEVERSION {n},0 PRODUCTVERSION {n},0 FILEOS 0x40004 FILETYPE 1
BEGIN BLOCK "StringFileInfo" BEGIN BLOCK "040904b0" BEGIN
VALUE "CompanyName", "Alado"
VALUE "FileDescription", "Alado"
VALUE "FileVersion", "{v}"
VALUE "InternalName", "Alado"
VALUE "LegalCopyright", "Alado"
VALUE "ProductName", "Alado"
VALUE "ProductVersion", "{v}.0"
END END BLOCK "VarFileInfo" BEGIN VALUE "Translation", 0x409, 1200 END END
"#, p(&icon), p(&manifest));
    fs::write(out.join("alado.rc"), rc).unwrap();
    let kits = PathBuf::from(env::var("ProgramFiles(x86)").unwrap_or_default()).join("Windows Kits/10/bin");
    let mut tools: Vec<PathBuf> = fs::read_dir(kits).into_iter().flatten().flatten().map(|d| d.path().join("x64/rc.exe")).filter(|f| f.exists()).collect();
    tools.sort();
    let tool = tools.pop().expect("Windows SDK (rc.exe) não encontrado");
    assert!(Command::new(tool).args(["/nologo", "/fo", "alado.res", "alado.rc"]).current_dir(&out).status().unwrap().success());
    println!("cargo:rustc-link-arg-bin=alado={}", out.join("alado.res").display());
}
