use std::fs;
use std::path::PathBuf;

/// Packs the repo's existing PNG icons into a standard Vista+ multi-size .ico
/// (raw PNG entries inside ICONDIR) and embeds it + app metadata in the Windows exe.
fn main() {
    println!("cargo:rerun-if-changed=build.rs");

    #[cfg(windows)]
    {
        let out_dir = PathBuf::from(std::env::var("OUT_DIR").expect("OUT_DIR"));
        let ico_path = out_dir.join("yogurt.ico");
        let icons_dir = PathBuf::from("../app/build/icons");
        let sizes: &[(u8, &str)] = &[
            (16, "16x16.png"),
            (24, "24x24.png"),
            (32, "32x32.png"),
            (48, "48x48.png"),
            (64, "64x64.png"),
            (128, "128x128.png"),
            (0, "256x256.png"), // 0 means 256px in ICO header
        ];

        let mut entries: Vec<(u8, Vec<u8>)> = Vec::new();
        for &(dim, name) in sizes {
            let p = icons_dir.join(name);
            println!("cargo:rerun-if-changed={}", p.display());
            if let Ok(bytes) = fs::read(&p) {
                entries.push((dim, bytes));
            }
        }

        if !entries.is_empty() {
            let count = entries.len() as u16;
            let mut ico = Vec::new();
            // ICONDIR header: reserved (0), type (1 = icon), count
            ico.extend_from_slice(&0u16.to_le_bytes());
            ico.extend_from_slice(&1u16.to_le_bytes());
            ico.extend_from_slice(&count.to_le_bytes());

            let mut offset: u32 = 6 + (entries.len() as u32) * 16;
            for (dim, data) in &entries {
                ico.push(*dim); // width
                ico.push(*dim); // height
                ico.push(0); // color count
                ico.push(0); // reserved
                ico.extend_from_slice(&1u16.to_le_bytes()); // color planes
                ico.extend_from_slice(&32u16.to_le_bytes()); // bits per pixel
                ico.extend_from_slice(&(data.len() as u32).to_le_bytes()); // byte size
                ico.extend_from_slice(&offset.to_le_bytes()); // image offset
                offset += data.len() as u32;
            }
            for (_, data) in &entries {
                ico.extend_from_slice(data);
            }

            if fs::write(&ico_path, ico).is_ok() {
                let mut res = winresource::WindowsResource::new();
                res.set_icon(ico_path.to_str().unwrap());
                res.set("ProductName", "Yogurt Reader");
                res.set("FileDescription", "Yogurt Reader — Lightweight Meeting Notes Viewer");
                res.set("LegalCopyright", "Copyright (c) 2026 Frigade / Yogurt Portable");
                let _ = res.compile();
            }
        }
    }
}
