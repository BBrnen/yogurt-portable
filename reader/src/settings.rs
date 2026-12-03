use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::fs;
use std::path::{Path, PathBuf};

pub const DEFAULT_BACKUP_FILE: &str = "Yogurt backup.zip";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReaderSettings {
    pub theme: String, // "system" | "light" | "dark" | "pink" | "pink-dark"
    pub backup_folder: Option<String>,
    pub folder_has_backup: bool,
    pub include_audio: bool,
    pub update_existing: bool,
    pub my_name: String,
    pub data_dir: String,
    pub portable_mode: bool,
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct SettingsPatch {
    pub theme: Option<String>,
    pub backup_folder: Option<Option<String>>,
    pub include_audio: Option<bool>,
    pub update_existing: Option<bool>,
    pub my_name: Option<String>,
}

/// Resolves the library data folder:
/// 1. `YOGURT_USER_DATA` environment variable (testing / custom profile)
/// 2. Portable mode: `<exe_dir>/yogurt-portable-data` (if exists) or `<exe_dir>/data` (if `portable.txt` exists beside the exe)
/// 3. Standard Yogurt profile: `%APPDATA%\Yogurt` (so existing Yogurt databases open immediately!)
pub fn resolve_data_dir() -> (PathBuf, bool) {
    if let Ok(env_dir) = std::env::var("YOGURT_USER_DATA") {
        let trimmed = env_dir.trim();
        if !trimmed.is_empty() {
            return (PathBuf::from(trimmed), false);
        }
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(exe_dir) = exe.parent() {
            let direct = exe_dir.join("yogurt-portable-data");
            if direct.is_dir() {
                return (direct, true);
            }
            if exe_dir.join("portable.txt").is_file() {
                return (exe_dir.join("data"), true);
            }
        }
    }
    let base = dirs::config_dir()
        .or_else(dirs::data_dir)
        .unwrap_or_else(|| PathBuf::from("."));
    (base.join("Yogurt"), false)
}

/// Always uses a writable user-local folder for WebView2 cache so the portable exe works even from read-only folders.
/// Uses a dedicated profile directory because custom low-RAM browser flags must not share a profile with default args.
pub fn resolve_webview_dir() -> PathBuf {
    let base = dirs::data_local_dir()
        .or_else(dirs::cache_dir)
        .unwrap_or_else(std::env::temp_dir);
    base.join("YogurtReader").join("WebView2-lite")
}

/// Returns today's local date formatted as `YYYY-MM-DD` with zero external date crate overhead.
pub fn today_ymd() -> String {
    #[cfg(windows)]
    {
        #[repr(C)]
        struct SystemTime {
            year: u16,
            month: u16,
            day_of_week: u16,
            day: u16,
            hour: u16,
            minute: u16,
            second: u16,
            milliseconds: u16,
        }
        unsafe extern "system" {
            fn GetLocalTime(lp_system_time: *mut SystemTime);
        }
        let mut st = SystemTime {
            year: 0,
            month: 0,
            day_of_week: 0,
            day: 0,
            hour: 0,
            minute: 0,
            second: 0,
            milliseconds: 0,
        };
        unsafe { GetLocalTime(&mut st) };
        if st.year >= 1970 {
            return format!("{:04}-{:02}-{:02}", st.year, st.month, st.day);
        }
    }
    // Howard Hinnant civil-from-days fallback (UTC) for non-Windows
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);
    let z = secs.div_euclid(86_400) + 719_468;
    let era = z.div_euclid(146_097);
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365;
    let y = (yoe as i64) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = y + if m <= 2 { 1 } else { 0 };
    format!("{:04}-{:02}-{:02}", year, m, d)
}

fn read_raw_map(path: &Path) -> Map<String, Value> {
    fs::read_to_string(path)
        .ok()
        .and_then(|s| serde_json::from_str::<Value>(&s).ok())
        .and_then(|v| v.as_object().cloned())
        .unwrap_or_default()
}

pub fn load_settings(data_dir: &Path, portable_mode: bool) -> ReaderSettings {
    let path = data_dir.join("settings.json");
    let map = read_raw_map(&path);

    let theme = map
        .get("theme")
        .and_then(Value::as_str)
        .filter(|t| matches!(*t, "system" | "light" | "dark" | "pink" | "pink-dark"))
        .unwrap_or("system")
        .to_string();

    let backup_folder = map
        .get("backupFolder")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned);

    let folder_has_backup = backup_folder
        .as_deref()
        .map(|f| Path::new(f).join(DEFAULT_BACKUP_FILE).is_file())
        .unwrap_or(false);

    // Reader defaults to text-only export (false) unless explicitly turned on; matches Yogurt's key when set.
    let include_audio = map
        .get("backupIncludeAudio")
        .and_then(Value::as_bool)
        .unwrap_or(false);

    let update_existing = map
        .get("backupUpdateExisting")
        .and_then(Value::as_bool)
        .unwrap_or(true);

    let my_name = map
        .get("myName")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();

    ReaderSettings {
        theme,
        backup_folder,
        folder_has_backup,
        include_audio,
        update_existing,
        my_name,
        data_dir: data_dir.to_string_lossy().to_string(),
        portable_mode,
    }
}

/// Patches settings.json while preserving all unknown keys written by full Yogurt.
pub fn save_settings(
    data_dir: &Path,
    portable_mode: bool,
    patch: &SettingsPatch,
) -> std::io::Result<ReaderSettings> {
    fs::create_dir_all(data_dir)?;
    let path = data_dir.join("settings.json");
    let mut map = read_raw_map(&path);

    if let Some(theme) = &patch.theme {
        if matches!(theme.as_str(), "system" | "light" | "dark" | "pink" | "pink-dark") {
            map.insert("theme".into(), Value::String(theme.clone()));
        }
    }
    if let Some(folder_opt) = &patch.backup_folder {
        match folder_opt {
            Some(f) if !f.trim().is_empty() => {
                map.insert("backupFolder".into(), Value::String(f.trim().to_string()));
            }
            _ => {
                map.remove("backupFolder");
            }
        }
    }
    if let Some(inc) = patch.include_audio {
        map.insert("backupIncludeAudio".into(), Value::Bool(inc));
    }
    if let Some(upd) = patch.update_existing {
        map.insert("backupUpdateExisting".into(), Value::Bool(upd));
    }
    if let Some(name) = &patch.my_name {
        let clean = name.split_whitespace().collect::<Vec<_>>().join(" ");
        if clean.is_empty() {
            map.remove("myName");
        } else {
            map.insert("myName".into(), Value::String(clean));
        }
    }

    let tmp = data_dir.join("settings.json.tmp");
    let json = serde_json::to_string_pretty(&Value::Object(map))
        .unwrap_or_else(|_| "{}".to_string());
    fs::write(&tmp, json)?;
    let _ = fs::rename(&tmp, &path).or_else(|_| {
        fs::copy(&tmp, &path)?;
        fs::remove_file(&tmp)
    });

    Ok(load_settings(data_dir, portable_mode))
}
