//! Build script: embed the procedural application icon and Windows DPI manifest into the executables.

fn main() {
    println!("cargo:rustc-check-cfg=cfg(rustpass_bundle)");
    println!("cargo:rerun-if-env-changed=RUSTPASS_MAC_BUNDLE");
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos")
        && std::env::var("RUSTPASS_MAC_BUNDLE").as_deref() == Ok("1")
    {
        println!("cargo:rerun-if-changed=packaging/macos/Finder.m");
        let out = std::path::PathBuf::from(std::env::var_os("OUT_DIR").unwrap());
        let obj = out.join("Finder.o");
        assert!(std::process::Command::new("clang")
            .args(["-fobjc-arc", "-c", "packaging/macos/Finder.m", "-o"])
            .arg(&obj)
            .status().unwrap().success());
        println!("cargo:rustc-link-arg-bin=rustpass={}", obj.display());
        println!("cargo:rustc-cfg=rustpass_bundle");
    }
    println!("cargo:rerun-if-changed=assets/icon.ico");
    println!("cargo:rerun-if-changed=assets/app.manifest");

    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() != Ok("windows") {
        return;
    }
    if !std::path::Path::new("assets/icon.ico").exists() {
        println!(
            "cargo:warning=assets/icon.ico missing - run `cargo run --example gen_icon` to generate it"
        );
        return;
    }

    let mut res = winres::WindowsResource::new();
    res.set_icon("assets/icon.ico");
    res.set_manifest_file("assets/app.manifest");
    if let Err(e) = res.compile() {
        println!("cargo:warning=resource compilation failed ({e}); icon/manifest not embedded");
    }
}
