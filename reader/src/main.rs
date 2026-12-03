#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod audio;
mod backup;
mod settings;
mod store;

use crate::settings::{DEFAULT_BACKUP_FILE, SettingsPatch};
use crate::store::Store;
use percent_encoding::percent_decode_str;
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, mpsc};
use tao::dpi::LogicalSize;
use tao::event::{Event, WindowEvent};
use tao::event_loop::{ControlFlow, EventLoopBuilder, EventLoopProxy};
use tao::window::{Theme, WindowBuilder};
use wry::http::header::{ACCEPT_RANGES, CACHE_CONTROL, CONTENT_LENGTH, CONTENT_RANGE, CONTENT_TYPE};
use wry::http::{Method, Request, Response, StatusCode};
#[cfg(windows)]
use wry::{MemoryUsageLevel, Theme as WryTheme, WebViewBuilderExtWindows, WebViewExtWindows};
use wry::{BackgroundThrottlingPolicy, WebContext, WebViewBuilder};

const INDEX_HTML: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/index.html"));
const STYLES_CSS: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/styles.css"));
const ICONS_JS: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/icons.js"));
const EDITOR_JS: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/editor.js"));
const LAYOUT_JS: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/layout.js"));
const APP_JS: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/app.js"));

#[cfg(windows)]
const LOW_RAM_WEBVIEW_ARGS_SW: &str = "\
--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection,msEdgeLLM,EdgeShoppingAssistant,msEdgeSidebarV2,msEdgeDiscover,msEdgeCollections,Translate,MediaRouter,OptimizationHints,BackForwardCache,AudioServiceOutOfProcess,StorageServiceOutOfProcess,InterestFeedContentSuggestions,AutofillServerCommunication,HeavyAdIntervention,WebGPU,Vulkan,SkiaGraphite,CalculateNativeWinOcclusion \
--enable-features=NetworkServiceInProcess \
--enable-low-end-device-mode \
--disable-gpu \
--disable-gpu-compositing \
--disable-crash-reporter \
--disable-breakpad \
--renderer-process-limit=1 \
--disable-background-networking \
--disable-component-update \
--disable-sync \
--disable-extensions \
--disable-domain-reliability \
--disable-client-side-phishing-detection \
--disable-default-apps \
--metrics-recording-only \
--no-first-run \
--disk-cache-size=1048576 \
--media-cache-size=1048576 \
--js-flags=\"--optimize-for-size --max-old-space-size=64\"";

#[cfg(windows)]
const LOW_RAM_WEBVIEW_ARGS_GPU: &str = "\
--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection,msEdgeLLM,EdgeShoppingAssistant,msEdgeSidebarV2,msEdgeDiscover,msEdgeCollections,Translate,MediaRouter,OptimizationHints,BackForwardCache,AudioServiceOutOfProcess,StorageServiceOutOfProcess,InterestFeedContentSuggestions,AutofillServerCommunication,HeavyAdIntervention,WebGPU,Vulkan,SkiaGraphite,CalculateNativeWinOcclusion \
--enable-features=NetworkServiceInProcess \
--enable-low-end-device-mode \
--disable-crash-reporter \
--disable-breakpad \
--renderer-process-limit=1 \
--disable-background-networking \
--disable-component-update \
--disable-sync \
--disable-extensions \
--disable-domain-reliability \
--disable-client-side-phishing-detection \
--disable-default-apps \
--metrics-recording-only \
--no-first-run \
--disk-cache-size=1048576 \
--media-cache-size=1048576 \
--js-flags=\"--optimize-for-size --max-old-space-size=64\"";

enum UserEvent {
    SetTheme(String),
}

struct AppState {
    store: Mutex<Store>,
    read_store: Mutex<Store>,
    data_dir: PathBuf,
    meetings_dir: PathBuf,
    portable_mode: bool,
    proxy: EventLoopProxy<UserEvent>,
    audio_playing: AtomicBool,
}

/// Tiny bounded worker pool so API/audio requests never spawn OS threads per request.
struct WorkerPool {
    tx: mpsc::Sender<Box<dyn FnOnce() + Send + 'static>>,
}

impl WorkerPool {
    fn new(workers: usize) -> Self {
        let (tx, rx) = mpsc::channel::<Box<dyn FnOnce() + Send + 'static>>();
        let rx = Arc::new(Mutex::new(rx));
        for idx in 0..workers.max(1) {
            let rx_c = Arc::clone(&rx);
            let _ = std::thread::Builder::new()
                .name(format!("yr-io-{idx}"))
                .stack_size(256 * 1024)
                .spawn(move || loop {
                    let job = {
                        let Ok(guard) = rx_c.lock() else { break };
                        guard.recv()
                    };
                    match job {
                        Ok(f) => f(),
                        Err(_) => break,
                    }
                });
        }
        Self { tx }
    }

    fn execute<F>(&self, f: F)
    where
        F: FnOnce() + Send + 'static,
    {
        let _ = self.tx.send(Box::new(f));
    }
}

#[cfg(windows)]
struct SingleInstanceGuard {
    handle: isize,
}

#[cfg(windows)]
impl Drop for SingleInstanceGuard {
    fn drop(&mut self) {
        unsafe extern "system" {
            fn CloseHandle(h: isize) -> i32;
        }
        if self.handle != 0 {
            unsafe { CloseHandle(self.handle) };
        }
    }
}

#[cfg(windows)]
fn acquire_single_instance(data_dir: &std::path::Path) -> Option<SingleInstanceGuard> {
    if std::env::var("YOGURT_ALLOW_MULTI").ok().as_deref() == Some("1") {
        return Some(SingleInstanceGuard { handle: 0 });
    }
    unsafe extern "system" {
        fn CreateMutexW(attrs: *const u8, initial_owner: i32, name: *const u16) -> isize;
        fn GetLastError() -> u32;
        fn FindWindowW(class_name: *const u16, window_name: *const u16) -> isize;
        fn ShowWindow(hwnd: isize, cmd: i32) -> i32;
        fn SetForegroundWindow(hwnd: isize) -> i32;
    }
    // FNV-1a 64-bit hash of normalized data_dir so portable installs in separate folders stay independent
    let key = data_dir.to_string_lossy().to_ascii_lowercase();
    let mut hash: u64 = 0xcbf29ce484222325;
    for b in key.as_bytes() {
        hash ^= *b as u64;
        hash = hash.wrapping_mul(0x100000001b3);
    }
    let name: Vec<u16> = format!("Local\\YogurtReader_{hash:016x}\0").encode_utf16().collect();
    let handle = unsafe { CreateMutexW(std::ptr::null(), 0, name.as_ptr()) };
    if handle == 0 {
        return Some(SingleInstanceGuard { handle: 0 });
    }
    const ERROR_ALREADY_EXISTS: u32 = 183;
    const SW_RESTORE: i32 = 9;
    if unsafe { GetLastError() } == ERROR_ALREADY_EXISTS {
        let title: Vec<u16> = "Yogurt Reader\0".encode_utf16().collect();
        let hwnd = unsafe { FindWindowW(std::ptr::null(), title.as_ptr()) };
        if hwnd != 0 {
            unsafe {
                ShowWindow(hwnd, SW_RESTORE);
                SetForegroundWindow(hwnd);
            }
        }
        drop(SingleInstanceGuard { handle });
        return None;
    }
    Some(SingleInstanceGuard { handle })
}

#[cfg(windows)]
fn trim_process_working_set() {
    unsafe extern "system" {
        fn GetCurrentProcess() -> isize;
        fn K32EmptyWorkingSet(proc: isize) -> i32;
    }
    unsafe {
        K32EmptyWorkingSet(GetCurrentProcess());
    }
}

/// Trims unused working-set pages across `Yogurt-Reader.exe` and its child WebView2 processes
/// so minimized or idle RAM is immediately available to other apps on low-RAM laptops.
#[cfg(windows)]
fn trim_process_tree_working_set() {
    use std::collections::HashSet;

    #[repr(C)]
    struct ProcessEntry32W {
        dw_size: u32,
        cnt_usage: u32,
        th32_process_id: u32,
        th32_default_heap_id: usize,
        th32_module_id: u32,
        cnt_threads: u32,
        th32_parent_process_id: u32,
        pc_pri_class_base: i32,
        dw_flags: u32,
        sz_exe_file: [u16; 260],
    }

    unsafe extern "system" {
        fn CreateToolhelp32Snapshot(flags: u32, pid: u32) -> isize;
        fn Process32FirstW(snap: isize, entry: *mut ProcessEntry32W) -> i32;
        fn Process32NextW(snap: isize, entry: *mut ProcessEntry32W) -> i32;
        fn OpenProcess(access: u32, inherit: i32, pid: u32) -> isize;
        fn K32EmptyWorkingSet(proc: isize) -> i32;
        fn CloseHandle(h: isize) -> i32;
    }

    trim_process_working_set();

    const TH32CS_SNAPPROCESS: u32 = 0x0000_0002;
    const INVALID_HANDLE_VALUE: isize = -1;
    const PROCESS_SET_QUOTA: u32 = 0x0100;
    const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;

    let snap = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) };
    if snap == 0 || snap == INVALID_HANDLE_VALUE {
        return;
    }

    let mut pairs: Vec<(u32, u32)> = Vec::new();
    let mut entry = ProcessEntry32W {
        dw_size: std::mem::size_of::<ProcessEntry32W>() as u32,
        cnt_usage: 0,
        th32_process_id: 0,
        th32_default_heap_id: 0,
        th32_module_id: 0,
        cnt_threads: 0,
        th32_parent_process_id: 0,
        pc_pri_class_base: 0,
        dw_flags: 0,
        sz_exe_file: [0u16; 260],
    };

    if unsafe { Process32FirstW(snap, &mut entry) } != 0 {
        loop {
            pairs.push((entry.th32_process_id, entry.th32_parent_process_id));
            if unsafe { Process32NextW(snap, &mut entry) } == 0 {
                break;
            }
        }
    }
    unsafe { CloseHandle(snap) };

    let my_pid = std::process::id();
    let mut tree = HashSet::new();
    tree.insert(my_pid);
    let mut changed = true;
    while changed {
        changed = false;
        for &(pid, ppid) in &pairs {
            if tree.contains(&ppid) && tree.insert(pid) {
                changed = true;
            }
        }
    }
    tree.remove(&my_pid);

    for pid in tree {
        let h = unsafe { OpenProcess(PROCESS_SET_QUOTA | PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
        if h != 0 {
            unsafe {
                K32EmptyWorkingSet(h);
                CloseHandle(h);
            }
        }
    }
}

#[cfg(windows)]
fn try_suspend_webview(webview: &wry::WebView) {
    use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2_3;
    use webview2_com::TrySuspendCompletedHandler;
    use windows_core::Interface;
    if let Ok(wv3) = webview.webview().cast::<ICoreWebView2_3>() {
        let handler = TrySuspendCompletedHandler::create(Box::new(|_err, _ok| {
            // Once Chromium finishes suspending the renderer, trim untouched pages across the tree
            trim_process_tree_working_set();
            Ok(())
        }));
        let _ = unsafe { wv3.TrySuspend(&handler) };
    }
}

#[cfg(windows)]
fn resume_webview(webview: &wry::WebView) {
    use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2_3;
    use windows_core::Interface;
    if let Ok(wv3) = webview.webview().cast::<ICoreWebView2_3>() {
        let _ = unsafe { wv3.Resume() };
    }
}

fn theme_bg_rgba(s: &str) -> (u8, u8, u8, u8) {
    match s {
        "dark" => (0x1b, 0x1b, 0x1d, 0xff),
        "pink" => (0xff, 0xf9, 0xfb, 0xff),
        "pink-dark" => (0x1d, 0x16, 0x1a, 0xff),
        _ => (0xff, 0xff, 0xff, 0xff),
    }
}

#[cfg(windows)]
fn parse_wry_theme(s: &str) -> WryTheme {
    match s {
        "dark" | "pink-dark" => WryTheme::Dark,
        "light" | "pink" => WryTheme::Light,
        _ => WryTheme::Auto,
    }
}

fn parse_theme(s: &str) -> Option<Theme> {
    match s {
        "dark" | "pink-dark" => Some(Theme::Dark),
        "light" | "pink" => Some(Theme::Light),
        _ => None, // System default
    }
}

fn open_path_in_explorer(path: &std::path::Path) {
    #[cfg(windows)]
    {
        let _ = std::process::Command::new("explorer").arg(path).spawn();
    }
    #[cfg(target_os = "macos")]
    {
        let _ = std::process::Command::new("open").arg(path).spawn();
    }
    #[cfg(target_os = "linux")]
    {
        let _ = std::process::Command::new("xdg-open").arg(path).spawn();
    }
}

fn open_external_url(url: &str) {
    if !url.starts_with("https://") && !url.starts_with("http://") {
        return;
    }
    #[cfg(windows)]
    {
        let _ = std::process::Command::new("rundll32")
            .args(["url.dll,FileProtocolHandler", url])
            .spawn();
    }
    #[cfg(target_os = "macos")]
    {
        let _ = std::process::Command::new("open").arg(url).spawn();
    }
    #[cfg(target_os = "linux")]
    {
        let _ = std::process::Command::new("xdg-open").arg(url).spawn();
    }
}

fn parse_query(query: Option<&str>) -> HashMap<String, String> {
    let mut map = HashMap::new();
    let Some(q) = query else { return map };
    for pair in q.split('&') {
        if pair.is_empty() {
            continue;
        }
        let (k, v) = pair.split_once('=').unwrap_or((pair, ""));
        let key = percent_decode_str(&k.replace('+', " ")).decode_utf8_lossy().into_owned();
        let val = percent_decode_str(&v.replace('+', " ")).decode_utf8_lossy().into_owned();
        map.insert(key, val);
    }
    map
}

fn json_response(status: StatusCode, value: Value) -> Response<Vec<u8>> {
    let body = serde_json::to_vec(&value).unwrap_or_else(|_| b"{}".to_vec());
    Response::builder()
        .status(status)
        .header(CONTENT_TYPE, "application/json; charset=utf-8")
        .header(CONTENT_LENGTH, body.len())
        .body(body)
        .unwrap()
}

fn text_response(status: StatusCode, content_type: &str, body: Vec<u8>) -> Response<Vec<u8>> {
    Response::builder()
        .status(status)
        .header(CONTENT_TYPE, content_type)
        .header(CONTENT_LENGTH, body.len())
        .body(body)
        .unwrap()
}

fn static_asset(method: &Method, path: &str) -> Option<(&'static str, &'static [u8])> {
    if *method != Method::GET {
        return None;
    }
    match path {
        "/" | "/index.html" => Some(("text/html; charset=utf-8", INDEX_HTML)),
        "/styles.css" => Some(("text/css; charset=utf-8", STYLES_CSS)),
        "/icons.js" => Some(("application/javascript; charset=utf-8", ICONS_JS)),
        "/editor.js" => Some(("application/javascript; charset=utf-8", EDITOR_JS)),
        "/layout.js" => Some(("application/javascript; charset=utf-8", LAYOUT_JS)),
        "/app.js" => Some(("application/javascript; charset=utf-8", APP_JS)),
        _ => None,
    }
}

fn static_response(content_type: &'static str, body: &'static [u8]) -> Response<Vec<u8>> {
    Response::builder()
        .status(StatusCode::OK)
        .header(CONTENT_TYPE, content_type)
        .header(CACHE_CONTROL, "public, max-age=31536000, immutable")
        .header(CONTENT_LENGTH, body.len())
        .body(body.to_vec())
        .unwrap()
}

fn handle_request(state: &AppState, req: Request<Vec<u8>>) -> Response<Vec<u8>> {
    let method = req.method().clone();
    let path = req.uri().path().to_string();
    let query = parse_query(req.uri().query());

    if let Some((ct, bytes)) = static_asset(&method, &path) {
        return static_response(ct, bytes);
    }

    // Audio streaming: GET /audio/<meeting_id>/<track>
    if method == Method::GET && path.starts_with("/audio/") {
        let parts: Vec<&str> = path.trim_start_matches("/audio/").split('/').collect();
        if parts.len() == 2 {
            let meeting_id = parts[0];
            let track = parts[1];
            if let Some(file_path) = audio::playback_file(&state.meetings_dir, meeting_id, track) {
                let range = req.headers().get("range").and_then(|v| v.to_str().ok());
                if let Ok(r) = audio::read_audio_range(&file_path, range) {
                    let mut builder = Response::builder()
                        .status(StatusCode::from_u16(r.status).unwrap_or(StatusCode::OK))
                        .header(CONTENT_TYPE, r.content_type)
                        .header(ACCEPT_RANGES, "bytes")
                        .header(CONTENT_LENGTH, r.body.len());
                    if let Some(cr) = r.content_range {
                        builder = builder.header(CONTENT_RANGE, cr);
                    }
                    return builder.body(r.body).unwrap();
                }
            }
        }
        return text_response(StatusCode::NOT_FOUND, "text/plain", b"Not found".to_vec());
    }

    // API endpoints
    if path.starts_with("/api/") {
        return handle_api(state, method, &path, &query, req.body());
    }

    text_response(StatusCode::NOT_FOUND, "text/plain", b"Not found".to_vec())
}

fn handle_api(
    state: &AppState,
    method: Method,
    path: &str,
    query: &HashMap<String, String>,
    body: &[u8],
) -> Response<Vec<u8>> {
    // Bootstrap: settings + folders + app version (uses read-only WAL connection)
    if method == Method::GET && path == "/api/bootstrap" {
        let cfg = settings::load_settings(&state.data_dir, state.portable_mode);
        let folders = state
            .read_store
            .lock()
            .ok()
            .and_then(|s| s.list_folders().ok())
            .unwrap_or_default();
        return json_response(
            StatusCode::OK,
            json!({
                "version": env!("CARGO_PKG_VERSION"),
                "settings": cfg,
                "folders": folders,
            }),
        );
    }

    // List known people (for attendee autocomplete — lazy-loaded on People popover open)
    if method == Method::GET && path == "/api/people" {
        let Ok(store) = state.read_store.lock() else {
            return json_response(StatusCode::INTERNAL_SERVER_ERROR, json!({ "error": "Database busy" }));
        };
        return match store.list_people() {
            Ok(people) => json_response(StatusCode::OK, json!({ "people": people })),
            Err(e) => json_response(StatusCode::INTERNAL_SERVER_ERROR, json!({ "error": e.to_string() })),
        };
    }

    // Create a new note/meeting
    if method == Method::POST && path == "/api/meetings" {
        #[derive(Deserialize, Default)]
        #[serde(rename_all = "camelCase")]
        struct Body { title: Option<String>, folder_id: Option<String> }
        let b = serde_json::from_slice::<Body>(body).unwrap_or_default();
        let Ok(store) = state.store.lock() else {
            return json_response(StatusCode::INTERNAL_SERVER_ERROR, json!({ "error": "Database busy" }));
        };
        return match store.create_meeting(b.title.as_deref(), b.folder_id.as_deref()) {
            Ok(id) => json_response(StatusCode::OK, json!({ "ok": true, "id": id })),
            Err(e) => json_response(StatusCode::INTERNAL_SERVER_ERROR, json!({ "error": e.to_string() })),
        };
    }

    // List meetings (active or trashed — read-only WAL connection)
    if method == Method::GET && path == "/api/meetings" {
        let folder = query.get("folder").map(String::as_str).filter(|s| !s.is_empty());
        let before_at = query.get("beforeAt").and_then(|s| s.parse::<i64>().ok());
        let before_id = query.get("beforeId").map(String::as_str).filter(|s| !s.is_empty());
        let limit = query.get("limit").and_then(|s| s.parse::<usize>().ok()).unwrap_or(40);
        let trashed = query.get("trashed").map(|s| s == "1" || s == "true").unwrap_or(false);
        let Ok(store) = state.read_store.lock() else {
            return json_response(StatusCode::INTERNAL_SERVER_ERROR, json!({ "error": "Database busy" }));
        };
        return match store.list_meetings(&state.meetings_dir, folder, before_at, before_id, limit, trashed) {
            Ok(cards) => json_response(StatusCode::OK, json!({ "cards": cards, "more": cards.len() == limit })),
            Err(e) => json_response(StatusCode::INTERNAL_SERVER_ERROR, json!({ "error": e.to_string() })),
        };
    }

    // Search (read-only WAL connection)
    if method == Method::GET && path == "/api/search" {
        let q = query.get("q").map(String::as_str).unwrap_or("");
        let folder = query.get("folder").map(String::as_str).filter(|s| !s.is_empty());
        let Ok(store) = state.read_store.lock() else {
            return json_response(StatusCode::INTERNAL_SERVER_ERROR, json!({ "error": "Database busy" }));
        };
        return match store.search(q, folder, 40) {
            Ok(hits) => json_response(StatusCode::OK, json!({ "hits": hits })),
            Err(e) => json_response(StatusCode::INTERNAL_SERVER_ERROR, json!({ "error": e.to_string() })),
        };
    }

    // Single meeting routes: /api/meeting/<id>[/action]
    if let Some(rest) = path.strip_prefix("/api/meeting/") {
        let segs: Vec<&str> = rest.split('/').collect();
        let id = segs.first().copied().unwrap_or("");
        if !audio::is_safe_id(id) {
            return json_response(StatusCode::BAD_REQUEST, json!({ "error": "Invalid meeting id" }));
        }

        if segs.len() == 1 && method == Method::GET {
            let detail_res = {
                let Ok(store) = state.read_store.lock() else {
                    return json_response(StatusCode::INTERNAL_SERVER_ERROR, json!({ "error": "Database busy" }));
                };
                store.get_meeting_detail(&state.meetings_dir, id)
            };
            return match detail_res {
                Ok(Some(detail)) => {
                    if let Ok(w) = state.store.try_lock() {
                        w.touch_last_opened(id);
                    }
                    json_response(StatusCode::OK, json!(detail))
                }
                Ok(None) => json_response(StatusCode::NOT_FOUND, json!({ "error": "Meeting not found" })),
                Err(e) => json_response(StatusCode::INTERNAL_SERVER_ERROR, json!({ "error": e.to_string() })),
            };
        }

        if segs.len() == 1 && method == Method::DELETE {
            let Ok(store) = state.store.lock() else {
                return json_response(StatusCode::INTERNAL_SERVER_ERROR, json!({ "error": "Database busy" }));
            };
            return match store.delete_meeting_forever(id, &state.meetings_dir) {
                Ok(ok) => json_response(StatusCode::OK, json!({ "ok": ok })),
                Err(e) => json_response(StatusCode::INTERNAL_SERVER_ERROR, json!({ "error": e.to_string() })),
            };
        }

        if segs.len() == 2 {
            match (method.clone(), segs[1]) {
                (Method::POST, "notes") => {
                    #[derive(Deserialize)]
                    struct Body { side: String, content: String }
                    let Ok(b) = serde_json::from_slice::<Body>(body) else {
                        return json_response(StatusCode::BAD_REQUEST, json!({ "error": "Invalid body" }));
                    };
                    let Ok(store) = state.store.lock() else {
                        return json_response(StatusCode::INTERNAL_SERVER_ERROR, json!({ "error": "Database busy" }));
                    };
                    return match store.save_notes(id, &b.side, &b.content) {
                        Ok(ok) => json_response(StatusCode::OK, json!({ "ok": ok })),
                        Err(e) => json_response(StatusCode::INTERNAL_SERVER_ERROR, json!({ "error": e.to_string() })),
                    };
                }
                (Method::POST, "rename") => {
                    #[derive(Deserialize)]
                    struct Body { title: String }
                    let Ok(b) = serde_json::from_slice::<Body>(body) else {
                        return json_response(StatusCode::BAD_REQUEST, json!({ "error": "Invalid body" }));
                    };
                    let Ok(store) = state.store.lock() else {
                        return json_response(StatusCode::INTERNAL_SERVER_ERROR, json!({ "error": "Database busy" }));
                    };
                    return match store.rename_meeting(id, &b.title) {
                        Ok(ok) => json_response(StatusCode::OK, json!({ "ok": ok })),
                        Err(e) => json_response(StatusCode::INTERNAL_SERVER_ERROR, json!({ "error": e.to_string() })),
                    };
                }
                (Method::POST, "folder") => {
                    #[derive(Deserialize)]
                    #[serde(rename_all = "camelCase")]
                    struct Body { folder_id: String, member: bool }
                    let Ok(b) = serde_json::from_slice::<Body>(body) else {
                        return json_response(StatusCode::BAD_REQUEST, json!({ "error": "Invalid body" }));
                    };
                    let Ok(store) = state.store.lock() else {
                        return json_response(StatusCode::INTERNAL_SERVER_ERROR, json!({ "error": "Database busy" }));
                    };
                    return match store.set_meeting_folder(id, &b.folder_id, b.member) {
                        Ok(()) => {
                            let folders = store.get_meeting_folders(id).unwrap_or_default();
                            json_response(StatusCode::OK, json!({ "ok": true, "folders": folders }))
                        }
                        Err(e) => json_response(StatusCode::INTERNAL_SERVER_ERROR, json!({ "error": e.to_string() })),
                    };
                }
                (Method::POST, "trash") => {
                    let Ok(store) = state.store.lock() else {
                        return json_response(StatusCode::INTERNAL_SERVER_ERROR, json!({ "error": "Database busy" }));
                    };
                    return match store.trash_meeting(id) {
                        Ok(ok) => json_response(StatusCode::OK, json!({ "ok": ok })),
                        Err(e) => json_response(StatusCode::INTERNAL_SERVER_ERROR, json!({ "error": e.to_string() })),
                    };
                }
                (Method::POST, "restore") => {
                    let Ok(store) = state.store.lock() else {
                        return json_response(StatusCode::INTERNAL_SERVER_ERROR, json!({ "error": "Database busy" }));
                    };
                    return match store.restore_meeting(id) {
                        Ok(ok) => json_response(StatusCode::OK, json!({ "ok": ok })),
                        Err(e) => json_response(StatusCode::INTERNAL_SERVER_ERROR, json!({ "error": e.to_string() })),
                    };
                }
                (Method::DELETE, "audio") => {
                    return match audio::delete_meeting_audio(&state.meetings_dir, id) {
                        Ok(deleted) => json_response(StatusCode::OK, json!({ "ok": true, "deleted": deleted })),
                        Err(e) => json_response(StatusCode::INTERNAL_SERVER_ERROR, json!({ "error": e.to_string() })),
                    };
                }
                (Method::POST, "attendees") => {
                    #[derive(Deserialize)]
                    struct Body {
                        action: String, // "add" | "remove" | "rename"
                        index: Option<usize>,
                        name: Option<String>,
                        email: Option<String>,
                    }
                    let Ok(b) = serde_json::from_slice::<Body>(body) else {
                        return json_response(StatusCode::BAD_REQUEST, json!({ "error": "Invalid body" }));
                    };
                    let Ok(store) = state.store.lock() else {
                        return json_response(StatusCode::INTERNAL_SERVER_ERROR, json!({ "error": "Database busy" }));
                    };
                    let ok_res = match b.action.as_str() {
                        "add" => store
                            .add_attendee(id, b.name.as_deref().unwrap_or(""), b.email.as_deref(), b.index)
                            .map(|ok| json!({ "ok": ok })),
                        "remove" => match b.index {
                            Some(idx) => store
                                .remove_attendee(id, idx)
                                .map(|removed| json!({ "ok": removed.is_some(), "removed": removed })),
                            None => Ok(json!({ "ok": false, "error": "Missing index" })),
                        },
                        "rename" => match b.index {
                            Some(idx) => store
                                .rename_attendee(id, idx, b.name.as_deref().unwrap_or(""), b.email.as_deref())
                                .map(|ok| json!({ "ok": ok })),
                            None => Ok(json!({ "ok": false, "error": "Missing index" })),
                        },
                        _ => Ok(json!({ "ok": false, "error": "Unknown attendee action" })),
                    };
                    return match ok_res {
                        Ok(mut val) => {
                            if let Ok(Some(attendees)) = store.get_meeting_attendees(id) {
                                if let Some(obj) = val.as_object_mut() {
                                    obj.insert("attendees".into(), json!(attendees));
                                }
                            }
                            json_response(StatusCode::OK, val)
                        }
                        Err(e) => json_response(StatusCode::INTERNAL_SERVER_ERROR, json!({ "error": e.to_string() })),
                    };
                }
                (Method::POST, "speaker") => {
                    #[derive(Deserialize)]
                    #[serde(rename_all = "camelCase")]
                    struct Body {
                        track: String,
                        old_speaker: Option<String>,
                        new_speaker: Option<String>,
                        segment_ids: Option<Vec<i64>>,
                    }
                    let Ok(b) = serde_json::from_slice::<Body>(body) else {
                        return json_response(StatusCode::BAD_REQUEST, json!({ "error": "Invalid body" }));
                    };
                    let Ok(store) = state.store.lock() else {
                        return json_response(StatusCode::INTERNAL_SERVER_ERROR, json!({ "error": "Database busy" }));
                    };
                    return match store.rename_speaker(
                        id,
                        &b.track,
                        b.old_speaker.as_deref(),
                        b.new_speaker.as_deref(),
                        b.segment_ids.as_deref(),
                    ) {
                        Ok(updated) => {
                            let seg_info = store.get_meeting_segments_and_speakers(id).ok().flatten();
                            json_response(StatusCode::OK, json!({
                                "ok": true,
                                "updated": updated,
                                "segments": seg_info.as_ref().map(|(s, _, _)| s),
                                "speakerOrder": seg_info.as_ref().map(|(_, o, _)| o),
                            }))
                        }
                        Err(e) => json_response(StatusCode::INTERNAL_SERVER_ERROR, json!({ "error": e.to_string() })),
                    };
                }
                _ => {}
            }
        }

        // Segment-level routes: /api/meeting/<id>/segment/<seg_id|restore>[/hidden]
        if segs.len() >= 3 && segs[1] == "segment" {
            if segs.len() == 3 && segs[2] == "restore" && method == Method::POST {
                #[derive(Deserialize)]
                #[serde(rename_all = "camelCase")]
                struct Body {
                    track: String,
                    start_ms: i64,
                    end_ms: i64,
                    text: String,
                    speaker: Option<String>,
                    #[serde(default)]
                    hidden: bool,
                }
                let Ok(b) = serde_json::from_slice::<Body>(body) else {
                    return json_response(StatusCode::BAD_REQUEST, json!({ "error": "Invalid body" }));
                };
                let Ok(store) = state.store.lock() else {
                    return json_response(StatusCode::INTERNAL_SERVER_ERROR, json!({ "error": "Database busy" }));
                };
                return match store.restore_segment(id, &b.track, b.start_ms, b.end_ms, &b.text, b.speaker.as_deref(), b.hidden) {
                    Ok(seg) => json_response(StatusCode::OK, json!({ "ok": true, "segment": seg })),
                    Err(e) => json_response(StatusCode::INTERNAL_SERVER_ERROR, json!({ "error": e.to_string() })),
                };
            }
            if let Ok(seg_id) = segs[2].parse::<i64>() {
                if segs.len() == 3 && method == Method::PATCH {
                    #[derive(Deserialize)]
                    struct Body { text: String }
                    let Ok(b) = serde_json::from_slice::<Body>(body) else {
                        return json_response(StatusCode::BAD_REQUEST, json!({ "error": "Invalid body" }));
                    };
                    let Ok(store) = state.store.lock() else {
                        return json_response(StatusCode::INTERNAL_SERVER_ERROR, json!({ "error": "Database busy" }));
                    };
                    return match store.update_segment_text(id, seg_id, &b.text) {
                        Ok(ok) => json_response(StatusCode::OK, json!({ "ok": ok })),
                        Err(e) => json_response(StatusCode::INTERNAL_SERVER_ERROR, json!({ "error": e.to_string() })),
                    };
                }
                if segs.len() == 3 && method == Method::DELETE {
                    let Ok(store) = state.store.lock() else {
                        return json_response(StatusCode::INTERNAL_SERVER_ERROR, json!({ "error": "Database busy" }));
                    };
                    return match store.delete_segment(id, seg_id) {
                        Ok(seg) => json_response(StatusCode::OK, json!({ "ok": seg.is_some(), "deleted": seg })),
                        Err(e) => json_response(StatusCode::INTERNAL_SERVER_ERROR, json!({ "error": e.to_string() })),
                    };
                }
                if segs.len() == 4 && segs[3] == "hidden" && method == Method::POST {
                    #[derive(Deserialize)]
                    struct Body { hidden: bool }
                    let Ok(b) = serde_json::from_slice::<Body>(body) else {
                        return json_response(StatusCode::BAD_REQUEST, json!({ "error": "Invalid body" }));
                    };
                    let Ok(store) = state.store.lock() else {
                        return json_response(StatusCode::INTERNAL_SERVER_ERROR, json!({ "error": "Database busy" }));
                    };
                    return match store.set_segment_hidden(id, seg_id, b.hidden) {
                        Ok(ok) => json_response(StatusCode::OK, json!({ "ok": ok })),
                        Err(e) => json_response(StatusCode::INTERNAL_SERVER_ERROR, json!({ "error": e.to_string() })),
                    };
                }
            }
        }
    }

    // Empty Trash
    if method == Method::POST && path == "/api/trash/empty" {
        let Ok(store) = state.store.lock() else {
            return json_response(StatusCode::INTERNAL_SERVER_ERROR, json!({ "error": "Database busy" }));
        };
        return match store.empty_trash(&state.meetings_dir) {
            Ok(removed) => json_response(StatusCode::OK, json!({ "ok": true, "removed": removed })),
            Err(e) => json_response(StatusCode::INTERNAL_SERVER_ERROR, json!({ "error": e.to_string() })),
        };
    }

    // Folders CRUD
    if method == Method::GET && path == "/api/folders" {
        let Ok(store) = state.read_store.lock() else {
            return json_response(StatusCode::INTERNAL_SERVER_ERROR, json!({ "error": "Database busy" }));
        };
        return match store.list_folders() {
            Ok(folders) => json_response(StatusCode::OK, json!({ "folders": folders })),
            Err(e) => json_response(StatusCode::INTERNAL_SERVER_ERROR, json!({ "error": e.to_string() })),
        };
    }
    if method == Method::POST && path == "/api/folders" {
        #[derive(Deserialize)]
        struct Body {
            name: String,
            #[serde(default)]
            icon: String,
            #[serde(default)]
            color: String,
        }
        let Ok(b) = serde_json::from_slice::<Body>(body) else {
            return json_response(StatusCode::BAD_REQUEST, json!({ "error": "Invalid body" }));
        };
        let Ok(store) = state.store.lock() else {
            return json_response(StatusCode::INTERNAL_SERVER_ERROR, json!({ "error": "Database busy" }));
        };
        return match store.create_folder(&b.name, &b.icon, &b.color) {
            Ok(folder) => json_response(StatusCode::OK, json!({ "ok": true, "folder": folder })),
            Err(e) => json_response(StatusCode::BAD_REQUEST, json!({ "error": e.to_string() })),
        };
    }
    if method == Method::POST && path == "/api/folders/reorder" {
        #[derive(Deserialize)]
        struct Body { ids: Vec<String> }
        let Ok(b) = serde_json::from_slice::<Body>(body) else {
            return json_response(StatusCode::BAD_REQUEST, json!({ "error": "Invalid body" }));
        };
        let Ok(store) = state.store.lock() else {
            return json_response(StatusCode::INTERNAL_SERVER_ERROR, json!({ "error": "Database busy" }));
        };
        return match store.reorder_folders(&b.ids) {
            Ok(ok) => json_response(StatusCode::OK, json!({ "ok": ok })),
            Err(e) => json_response(StatusCode::INTERNAL_SERVER_ERROR, json!({ "error": e.to_string() })),
        };
    }
    if let Some(rest) = path.strip_prefix("/api/folders/") {
        let fsegs: Vec<&str> = rest.split('/').collect();
        let fid = fsegs.first().copied().unwrap_or("");
        if !audio::is_safe_id(fid) {
            return json_response(StatusCode::BAD_REQUEST, json!({ "error": "Invalid folder id" }));
        }
        if fsegs.len() == 2 && fsegs[1] == "meetings" && method == Method::POST {
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct Body { meeting_ids: Vec<String>, member: bool }
            let Ok(b) = serde_json::from_slice::<Body>(body) else {
                return json_response(StatusCode::BAD_REQUEST, json!({ "error": "Invalid body" }));
            };
            let Ok(store) = state.store.lock() else {
                return json_response(StatusCode::INTERNAL_SERVER_ERROR, json!({ "error": "Database busy" }));
            };
            return match store.set_meetings_folder(&b.meeting_ids, fid, b.member) {
                Ok(()) => json_response(StatusCode::OK, json!({ "ok": true })),
                Err(e) => json_response(StatusCode::INTERNAL_SERVER_ERROR, json!({ "error": e.to_string() })),
            };
        }
        if fsegs.len() == 1 && method == Method::PATCH {
            #[derive(Deserialize)]
            struct Body { name: Option<String>, icon: Option<String>, color: Option<String> }
            let Ok(b) = serde_json::from_slice::<Body>(body) else {
                return json_response(StatusCode::BAD_REQUEST, json!({ "error": "Invalid body" }));
            };
            let Ok(store) = state.store.lock() else {
                return json_response(StatusCode::INTERNAL_SERVER_ERROR, json!({ "error": "Database busy" }));
            };
            return match store.update_folder(fid, b.name.as_deref(), b.icon.as_deref(), b.color.as_deref()) {
                Ok(ok) => json_response(StatusCode::OK, json!({ "ok": ok })),
                Err(e) => json_response(StatusCode::INTERNAL_SERVER_ERROR, json!({ "error": e.to_string() })),
            };
        }
        if fsegs.len() == 1 && method == Method::DELETE {
            let Ok(store) = state.store.lock() else {
                return json_response(StatusCode::INTERNAL_SERVER_ERROR, json!({ "error": "Database busy" }));
            };
            return match store.delete_folder(fid) {
                Ok(ok) => json_response(StatusCode::OK, json!({ "ok": ok })),
                Err(e) => json_response(StatusCode::INTERNAL_SERVER_ERROR, json!({ "error": e.to_string() })),
            };
        }
    }

    // Settings
    if method == Method::POST && path == "/api/settings" {
        let Ok(patch) = serde_json::from_slice::<SettingsPatch>(body) else {
            return json_response(StatusCode::BAD_REQUEST, json!({ "error": "Invalid settings payload" }));
        };
        return match settings::save_settings(&state.data_dir, state.portable_mode, &patch) {
            Ok(updated) => {
                if let Some(theme) = patch.theme {
                    let _ = state.proxy.send_event(UserEvent::SetTheme(theme));
                }
                json_response(StatusCode::OK, json!({ "ok": true, "settings": updated }))
            }
            Err(e) => json_response(StatusCode::INTERNAL_SERVER_ERROR, json!({ "error": e.to_string() })),
        };
    }

    // Backup folder picker & operations
    if method == Method::POST && path == "/api/backup/choose-folder" {
        let cur = settings::load_settings(&state.data_dir, state.portable_mode);
        let mut dlg = rfd::FileDialog::new().set_title("Choose a Yogurt backup folder");
        if let Some(f) = &cur.backup_folder {
            dlg = dlg.set_directory(f);
        }
        if let Some(picked) = dlg.pick_folder() {
            let patch = SettingsPatch {
                backup_folder: Some(Some(picked.to_string_lossy().to_string())),
                ..Default::default()
            };
            if let Ok(updated) = settings::save_settings(&state.data_dir, state.portable_mode, &patch) {
                return json_response(StatusCode::OK, json!({ "ok": true, "settings": updated }));
            }
        }
        return json_response(StatusCode::OK, json!({ "ok": false, "cancelled": true, "settings": cur }));
    }

    if method == Method::POST && path == "/api/backup/clear-folder" {
        let patch = SettingsPatch { backup_folder: Some(None), ..Default::default() };
        return match settings::save_settings(&state.data_dir, state.portable_mode, &patch) {
            Ok(updated) => json_response(StatusCode::OK, json!({ "ok": true, "settings": updated })),
            Err(e) => json_response(StatusCode::INTERNAL_SERVER_ERROR, json!({ "error": e.to_string() })),
        };
    }

    if method == Method::POST && path == "/api/backup/open-folder" {
        #[derive(Deserialize, Default)]
        #[serde(rename_all = "camelCase")]
        struct Body { #[serde(default)] data_dir: bool }
        let b = serde_json::from_slice::<Body>(body).unwrap_or_default();
        if b.data_dir {
            open_path_in_explorer(&state.data_dir);
        } else {
            let cfg = settings::load_settings(&state.data_dir, state.portable_mode);
            if let Some(f) = cfg.backup_folder {
                open_path_in_explorer(std::path::Path::new(&f));
            }
        }
        return json_response(StatusCode::OK, json!({ "ok": true }));
    }

    if method == Method::POST && path == "/api/backup/import" {
        #[derive(Deserialize, Default)]
        #[serde(rename_all = "camelCase")]
        struct Body {
            #[serde(default)] from_folder: bool,
            update_existing: Option<bool>,
        }
        let b = serde_json::from_slice::<Body>(body).unwrap_or_default();
        let cfg = settings::load_settings(&state.data_dir, state.portable_mode);
        let update_existing = b.update_existing.unwrap_or(cfg.update_existing);

        let zip_path = if b.from_folder {
            let Some(folder) = cfg.backup_folder else {
                return json_response(StatusCode::OK, json!({ "ok": false, "error": "No backup folder selected yet." }));
            };
            let p = PathBuf::from(&folder).join(DEFAULT_BACKUP_FILE);
            if !p.is_file() {
                return json_response(StatusCode::OK, json!({ "ok": false, "error": format!("No '{DEFAULT_BACKUP_FILE}' found in the backup folder.") }));
            }
            p
        } else {
            let mut dlg = rfd::FileDialog::new()
                .set_title("Import Yogurt backup")
                .add_filter("Yogurt Backup (.zip)", &["zip"]);
            if let Some(folder) = &cfg.backup_folder {
                dlg = dlg.set_directory(folder);
            } else if let Some(docs) = dirs::document_dir() {
                dlg = dlg.set_directory(docs);
            }
            let Some(picked) = dlg.pick_file() else {
                return json_response(StatusCode::OK, json!({ "ok": false, "cancelled": true }));
            };
            picked
        };

        let Ok(mut store) = state.store.lock() else {
            return json_response(StatusCode::INTERNAL_SERVER_ERROR, json!({ "ok": false, "error": "Database busy" }));
        };
        let res = backup::import_backup(&mut store.db, &state.meetings_dir, &zip_path, update_existing);
        return json_response(StatusCode::OK, json!(res));
    }

    if method == Method::POST && path == "/api/backup/export" {
        #[derive(Deserialize, Default)]
        #[serde(rename_all = "camelCase")]
        struct Body {
            #[serde(default)] to_folder: bool,
            include_audio: Option<bool>,
        }
        let b = serde_json::from_slice::<Body>(body).unwrap_or_default();
        let cfg = settings::load_settings(&state.data_dir, state.portable_mode);
        let include_audio = b.include_audio.unwrap_or(cfg.include_audio);

        let out_path = if b.to_folder {
            let Some(folder) = cfg.backup_folder else {
                return json_response(StatusCode::OK, json!({ "ok": false, "error": "No backup folder selected yet." }));
            };
            PathBuf::from(&folder).join(DEFAULT_BACKUP_FILE)
        } else {
            let today = settings::today_ymd();
            let mut dlg = rfd::FileDialog::new()
                .set_title("Export Yogurt backup")
                .set_file_name(format!("Yogurt backup {today}.zip"))
                .add_filter("Zip archive", &["zip"]);
            if let Some(folder) = &cfg.backup_folder {
                dlg = dlg.set_directory(folder);
            } else if let Some(docs) = dirs::document_dir() {
                dlg = dlg.set_directory(docs);
            }
            let Some(picked) = dlg.save_file() else {
                return json_response(StatusCode::OK, json!({ "ok": false, "cancelled": true }));
            };
            picked
        };

        let Ok(store) = state.store.lock() else {
            return json_response(StatusCode::INTERNAL_SERVER_ERROR, json!({ "ok": false, "error": "Database busy" }));
        };
        let res = backup::export_backup(&store.db, &state.meetings_dir, &out_path, include_audio);
        return json_response(StatusCode::OK, json!(res));
    }

    // Export a single meeting as Markdown (.md)
    if method == Method::POST && path == "/api/export-markdown" {
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct Body { default_name: String, content: String }
        let Ok(b) = serde_json::from_slice::<Body>(body) else {
            return json_response(StatusCode::BAD_REQUEST, json!({ "error": "Invalid body" }));
        };
        let mut dlg = rfd::FileDialog::new()
            .set_title("Export meeting as Markdown")
            .set_file_name(&b.default_name)
            .add_filter("Markdown", &["md"]);
        if let Some(docs) = dirs::document_dir() {
            dlg = dlg.set_directory(docs);
        }
        let Some(picked) = dlg.save_file() else {
            return json_response(StatusCode::OK, json!({ "ok": false, "cancelled": true }));
        };
        return match fs::write(&picked, b.content.as_bytes()) {
            Ok(()) => json_response(StatusCode::OK, json!({ "ok": true, "path": picked.to_string_lossy() })),
            Err(e) => json_response(StatusCode::INTERNAL_SERVER_ERROR, json!({ "ok": false, "error": e.to_string() })),
        };
    }

    json_response(StatusCode::NOT_FOUND, json!({ "error": "Unknown API endpoint" }))
}

fn main() -> wry::Result<()> {
    let (data_dir, portable_mode) = settings::resolve_data_dir();
    let _ = fs::create_dir_all(&data_dir);

    #[cfg(windows)]
    let _single_instance = match acquire_single_instance(&data_dir) {
        Some(g) => g,
        None => return Ok(()),
    };

    let db_path = data_dir.join("yogurt.db");
    let meetings_dir = data_dir.join("meetings");
    let store = Store::open(&db_path).expect("Failed to open Yogurt database");
    let read_store = Store::open_readonly(&db_path).unwrap_or_else(|_| {
        Store::open(&db_path).expect("Failed to open Yogurt read database")
    });
    let initial_settings = settings::load_settings(&data_dir, portable_mode);

    let event_loop = EventLoopBuilder::<UserEvent>::with_user_event().build();
    let proxy = event_loop.create_proxy();

    let window = WindowBuilder::new()
        .with_title("Yogurt Reader")
        .with_inner_size(LogicalSize::new(1120.0, 760.0))
        .with_min_inner_size(LogicalSize::new(680.0, 480.0))
        .with_theme(parse_theme(&initial_settings.theme))
        .build(&event_loop)
        .expect("Failed to create window");

    let state = Arc::new(AppState {
        store: Mutex::new(store),
        read_store: Mutex::new(read_store),
        data_dir,
        meetings_dir,
        portable_mode,
        proxy,
        audio_playing: AtomicBool::new(false),
    });

    let pool = Arc::new(WorkerPool::new(3));
    let webview_dir = settings::resolve_webview_dir();
    let _ = fs::create_dir_all(&webview_dir);
    let mut web_context = WebContext::new(Some(webview_dir));

    let state_proto = Arc::clone(&state);
    let pool_proto = Arc::clone(&pool);
    let state_ipc = Arc::clone(&state);
    let builder = WebViewBuilder::new_with_web_context(&mut web_context)
        .with_devtools(cfg!(debug_assertions))
        .with_background_throttling(BackgroundThrottlingPolicy::Throttle)
        .with_background_color(theme_bg_rgba(&initial_settings.theme))
        .with_ipc_handler(move |req| {
            let msg = req.body().as_str();
            if msg == "audio:playing" {
                state_ipc.audio_playing.store(true, Ordering::Relaxed);
            } else if msg == "audio:paused" {
                state_ipc.audio_playing.store(false, Ordering::Relaxed);
            }
        })
        .with_asynchronous_custom_protocol("yogurt".into(), move |_webview_id, request, responder| {
            // Serve minified static assets synchronously (zero thread spawn or channel hop)
            if let Some((ct, bytes)) = static_asset(request.method(), request.uri().path()) {
                responder.respond(static_response(ct, bytes));
                return;
            }
            let st = Arc::clone(&state_proto);
            pool_proto.execute(move || {
                let response = handle_request(&st, request);
                responder.respond(response);
            });
        })
        .with_navigation_handler(|uri| {
            if uri.starts_with("http://yogurt.localhost") || uri.starts_with("https://yogurt.localhost") || uri.starts_with("yogurt://") {
                true
            } else {
                open_external_url(&uri);
                false
            }
        })
        .with_url("yogurt://localhost");

    #[cfg(windows)]
    let builder = {
        let use_gpu = std::env::var("YOGURT_GPU").ok().as_deref() == Some("1");
        let args = if use_gpu {
            LOW_RAM_WEBVIEW_ARGS_GPU
        } else {
            LOW_RAM_WEBVIEW_ARGS_SW
        };
        builder
            .with_https_scheme(true)
            .with_additional_browser_args(args)
            .with_browser_accelerator_keys(false)
            .with_theme(parse_wry_theme(&initial_settings.theme))
    };

    #[cfg(any(target_os = "windows", target_os = "macos"))]
    let webview = builder.build(&window)?;
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    let webview = {
        use tao::platform::unix::WindowExtUnix;
        use wry::WebViewBuilderExtUnix;
        let vbox = window.default_vbox().unwrap();
        builder.build_gtk(vbox)?
    };

    #[cfg(windows)]
    {
        let _ = webview.set_memory_usage_level(MemoryUsageLevel::Low);
        // One-shot post-startup working-set trim once WebView2 finishes cold init so untouched
        // bootstrap/DLL pages return to Windows immediately on low-RAM laptops.
        let _ = std::thread::Builder::new()
            .name("yr-trim".into())
            .stack_size(128 * 1024)
            .spawn(|| {
                std::thread::sleep(std::time::Duration::from_secs(3));
                trim_process_tree_working_set();
            });
    }

    let mut was_minimized = false;
    let mut is_suspended = false;
    let state_loop = Arc::clone(&state);

    event_loop.run(move |event, _, control_flow| {
        #[cfg(windows)]
        let _keep_guard = &_single_instance;
        *control_flow = ControlFlow::Wait;
        match event {
            Event::WindowEvent { event: WindowEvent::CloseRequested, .. } => {
                *control_flow = ControlFlow::Exit;
            }
            Event::WindowEvent { event: WindowEvent::Resized(size), .. } => {
                let minimized = (size.width == 0 && size.height == 0) || window.is_minimized();
                if minimized != was_minimized {
                    was_minimized = minimized;
                    #[cfg(windows)]
                    {
                        if minimized {
                            let _ = webview.set_memory_usage_level(MemoryUsageLevel::Low);
                            // Suspend WebView2 to release renderer RAM, except while continuous audio plays
                            if !state_loop.audio_playing.load(Ordering::Relaxed) {
                                let _ = webview.set_visible(false);
                                try_suspend_webview(&webview);
                                is_suspended = true;
                            }
                            trim_process_tree_working_set();
                        } else {
                            if is_suspended {
                                resume_webview(&webview);
                                let _ = webview.set_visible(true);
                                is_suspended = false;
                            }
                            let _ = webview.set_memory_usage_level(MemoryUsageLevel::Low);
                        }
                    }
                }
            }
            Event::UserEvent(UserEvent::SetTheme(theme)) => {
                window.set_theme(parse_theme(&theme));
                let _ = webview.set_background_color(theme_bg_rgba(&theme));
                #[cfg(windows)]
                {
                    let _ = webview.set_theme(parse_wry_theme(&theme));
                }
            }
            _ => {}
        }
    });
}
