fn main() {
    println!("cargo:rerun-if-changed=../scripts/prepare-node.mjs");
    let status = std::process::Command::new("node")
        .arg("../scripts/prepare-node.mjs")
        .arg(std::env::var_os("TARGET").unwrap())
        .status()
        .expect("Node.js is required to build Pine");
    assert!(
        status.success(),
        "could not prepare the bundled Node.js runtime"
    );
    tauri_build::build()
}
