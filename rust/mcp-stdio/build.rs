use std::{env, fs, path::PathBuf, process::Command};

fn main() {
    // Share the Node entry's instructions without shipping a second resource or
    // reading the builder's project or environment defaults into the binary.
    println!("cargo:rerun-if-changed=../../mcp-stdio.cjs");
    let output = Command::new("node")
        .args([
            "-e",
            "process.stdout.write(require('../../mcp-stdio.cjs').buildInstructions({}))",
        ])
        .output()
        .expect("Node.js is required at build time to extract the MCP instructions");
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    let dir = PathBuf::from(env::var_os("OUT_DIR").expect("Cargo OUT_DIR"));
    fs::write(dir.join("instructions.txt"), output.stdout).expect("write MCP instructions");
}
