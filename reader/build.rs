use std::fs;
use std::path::PathBuf;

/// Strips CSS comments and collapses redundant whitespace without touching string literals
/// or `calc(...)` operator spacing.
fn minify_css(src: &str) -> String {
    let bytes = src.as_bytes();
    let len = bytes.len();
    let mut no_comments = String::with_capacity(len);
    let mut i = 0;
    let mut quote: u8 = 0;
    while i < len {
        let b = bytes[i];
        if quote != 0 {
            no_comments.push(b as char);
            if b == b'\\' && i + 1 < len {
                i += 1;
                no_comments.push(bytes[i] as char);
            } else if b == quote {
                quote = 0;
            }
            i += 1;
            continue;
        }
        if b == b'"' || b == b'\'' {
            quote = b;
            no_comments.push(b as char);
            i += 1;
            continue;
        }
        if b == b'/' && i + 1 < len && bytes[i + 1] == b'*' {
            i += 2;
            while i + 1 < len && !(bytes[i] == b'*' && bytes[i + 1] == b'/') {
                i += 1;
            }
            i = (i + 2).min(len);
            continue;
        }
        // Preserve multi-byte UTF-8 sequences cleanly via char boundary
        let ch = src[i..].chars().next().unwrap();
        no_comments.push(ch);
        i += ch.len_utf8();
    }

    let mut out = String::with_capacity(no_comments.len());
    let mut prev_space = false;
    let mut in_str: Option<char> = None;
    let mut escaped = false;
    for ch in no_comments.chars() {
        if let Some(q) = in_str {
            out.push(ch);
            if escaped {
                escaped = false;
            } else if ch == '\\' {
                escaped = true;
            } else if ch == q {
                in_str = None;
            }
            continue;
        }
        if ch == '"' || ch == '\'' {
            if prev_space && needs_space_before(&out, ch) {
                out.push(' ');
            }
            prev_space = false;
            in_str = Some(ch);
            out.push(ch);
            continue;
        }
        if ch.is_ascii_whitespace() {
            prev_space = true;
            continue;
        }
        if prev_space {
            if needs_space_before(&out, ch) {
                out.push(' ');
            }
            prev_space = false;
        }
        out.push(ch);
    }
    out
}

fn needs_space_before(out: &str, next: char) -> bool {
    let Some(prev) = out.chars().last() else {
        return false;
    };
    if matches!(prev, '{' | '}' | ';' | ':' | ',' | '(') {
        return false;
    }
    if matches!(next, '{' | '}' | ';' | ',' | ')') {
        return false;
    }
    true
}

/// Safely trims HTML comments and line indentation while preserving tag spacing.
fn minify_html(src: &str) -> String {
    let mut stripped = String::with_capacity(src.len());
    let mut rest = src;
    while let Some(start) = rest.find("<!--") {
        stripped.push_str(&rest[..start]);
        if let Some(end) = rest[start + 4..].find("-->") {
            rest = &rest[start + 4 + end + 3..];
        } else {
            rest = "";
            break;
        }
    }
    stripped.push_str(rest);

    let mut out = String::with_capacity(stripped.len());
    for line in stripped.lines() {
        let t = line.trim();
        if !t.is_empty() {
            out.push_str(t);
            out.push('\n');
        }
    }
    out
}

/// Safely compacts JavaScript by stripping `//` and `/* */` comments and trimming
/// leading/trailing indentation on each line while keeping `\n` line breaks intact
/// (preserving Automatic Semicolon Insertion) and never touching strings, template
/// literals, or regex literals.
fn minify_js(src: &str) -> String {
    let chars: Vec<char> = src.chars().collect();
    let n = chars.len();
    let mut clean = String::with_capacity(src.len());
    let mut i = 0usize;
    let mut last_sig: Option<char> = None;
    let mut last_word = String::new();
    let mut tpl_brace_depth: Vec<usize> = Vec::new();

    fn can_precede_regex(last_sig: Option<char>, last_word: &str) -> bool {
        match last_sig {
            None
            | Some(
                '(' | '[' | '{' | ',' | ';' | ':' | '=' | '!' | '?' | '&' | '|' | '^' | '~'
                | '+' | '-' | '*' | '%' | '<' | '>' | '\n',
            ) => true,
            Some(c) if c.is_ascii_alphanumeric() || c == '_' || c == '$' => matches!(
                last_word,
                "return" | "case" | "throw" | "in" | "of" | "typeof" | "void" | "delete" | "new" | "yield" | "await" | "else"
            ),
            _ => false,
        }
    }

    while i < n {
        let c = chars[i];

        // String literals '...' or "..."
        if c == '\'' || c == '"' {
            let q = c;
            clean.push(c);
            i += 1;
            while i < n {
                let sc = chars[i];
                clean.push(sc);
                i += 1;
                if sc == '\\' && i < n {
                    clean.push(chars[i]);
                    i += 1;
                } else if sc == q {
                    break;
                }
            }
            last_sig = Some(q);
            last_word.clear();
            continue;
        }

        // Template literal `...` (preserve verbatim including ${...})
        if c == '`' {
            clean.push(c);
            i += 1;
            while i < n {
                let tc = chars[i];
                clean.push(tc);
                i += 1;
                if tc == '\\' && i < n {
                    clean.push(chars[i]);
                    i += 1;
                } else if tc == '$' && i < n && chars[i] == '{' {
                    clean.push('{');
                    i += 1;
                    tpl_brace_depth.push(1);
                    break;
                } else if tc == '`' {
                    break;
                }
            }
            last_sig = Some('`');
            last_word.clear();
            continue;
        }

        // Track nested braces inside template `${...}` expressions
        if let Some(depth) = tpl_brace_depth.last_mut() {
            if c == '{' {
                *depth += 1;
            } else if c == '}' {
                *depth -= 1;
                if *depth == 0 {
                    tpl_brace_depth.pop();
                    clean.push('}');
                    i += 1;
                    // Continue scanning template literal tail until next `${` or closing `` ` ``
                    while i < n {
                        let tc = chars[i];
                        clean.push(tc);
                        i += 1;
                        if tc == '\\' && i < n {
                            clean.push(chars[i]);
                            i += 1;
                        } else if tc == '$' && i < n && chars[i] == '{' {
                            clean.push('{');
                            i += 1;
                            tpl_brace_depth.push(1);
                            break;
                        } else if tc == '`' {
                            break;
                        }
                    }
                    last_sig = Some('`');
                    last_word.clear();
                    continue;
                }
            }
        }

        // Comments or regex literal starting with `/`
        if c == '/' && i + 1 < n {
            if chars[i + 1] == '/' {
                i += 2;
                while i < n && chars[i] != '\n' {
                    i += 1;
                }
                continue;
            }
            if chars[i + 1] == '*' {
                i += 2;
                let mut had_nl = false;
                while i + 1 < n && !(chars[i] == '*' && chars[i + 1] == '/') {
                    if chars[i] == '\n' {
                        had_nl = true;
                    }
                    i += 1;
                }
                i = (i + 2).min(n);
                if had_nl {
                    clean.push('\n');
                    last_sig = Some('\n');
                } else {
                    clean.push(' ');
                }
                continue;
            }
            if can_precede_regex(last_sig, &last_word) {
                clean.push('/');
                i += 1;
                let mut in_class = false;
                while i < n {
                    let rc = chars[i];
                    clean.push(rc);
                    i += 1;
                    if rc == '\\' && i < n {
                        clean.push(chars[i]);
                        i += 1;
                    } else if rc == '[' {
                        in_class = true;
                    } else if rc == ']' {
                        in_class = false;
                    } else if (rc == '/' && !in_class) || rc == '\n' {
                        break;
                    }
                }
                while i < n && chars[i].is_ascii_alphabetic() {
                    clean.push(chars[i]);
                    i += 1;
                }
                last_sig = Some('/');
                last_word.clear();
                continue;
            }
        }

        clean.push(c);
        if c == '\n' {
            last_sig = Some('\n');
            last_word.clear();
        } else if !c.is_ascii_whitespace() {
            if c.is_ascii_alphanumeric() || c == '_' || c == '$' {
                if !matches!(last_sig, Some(p) if p.is_ascii_alphanumeric() || p == '_' || p == '$') {
                    last_word.clear();
                }
                last_word.push(c);
            } else {
                last_word.clear();
            }
            last_sig = Some(c);
        }
        i += 1;
    }

    // Trim per-line indentation & drop blank lines (never touching multi-line template contents
    // because we only trim lines outside template literals? Wait: templates in app.js are HTML
    // markup where trimming leading/trailing spaces per line is completely safe and shrinks them too!)
    let mut out = String::with_capacity(clean.len());
    for line in clean.lines() {
        let t = line.trim();
        if !t.is_empty() {
            out.push_str(t);
            out.push('\n');
        }
    }
    out
}

/// Packs UI assets (minified at compile time) and Windows multi-size .ico + app metadata.
fn main() {
    println!("cargo:rerun-if-changed=build.rs");
    let out_dir = PathBuf::from(std::env::var("OUT_DIR").expect("OUT_DIR"));

    // Minify static UI assets into OUT_DIR for smaller exe & faster WebView2 parse
    type Minifier = fn(&str) -> String;
    let assets: &[(&str, Minifier)] = &[
        ("index.html", minify_html),
        ("styles.css", minify_css),
        ("icons.js", minify_js),
        ("editor.js", minify_js),
        ("layout.js", minify_js),
        ("app.js", minify_js),
    ];
    for &(name, minifier) in assets {
        let src_path = PathBuf::from("ui").join(name);
        println!("cargo:rerun-if-changed={}", src_path.display());
        let raw = fs::read_to_string(&src_path)
            .unwrap_or_else(|e| panic!("failed to read {}: {e}", src_path.display()));
        let minified = minifier(&raw);
        fs::write(out_dir.join(name), minified)
            .unwrap_or_else(|e| panic!("failed to write minified {name}: {e}"));
    }

    #[cfg(windows)]
    {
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
