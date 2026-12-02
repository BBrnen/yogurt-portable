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
use std::sync::{Arc, Mutex};
use tao::dpi::LogicalSize;
use tao::event::{Event, WindowEvent};
use tao::event_loop::{ControlFlow, EventLoopBuilder, EventLoopProxy};
use tao::window::{Theme, WindowBuilder};
use wry::http::header::{ACCEPT_RANGES, CONTENT_LENGTH, CONTENT_RANGE, CONTENT_TYPE};
use wry::http::{Method, Request, Response, StatusCode};
#[cfg(windows)]
use wry::WebViewBuilderExtWindows;
use wry::{WebContext, WebViewBuilder};

const INDEX_HTML: &str = include_str!("../ui/index.html");
const STYLES_CSS: &str = include_str!("../ui/styles.css");
const ICONS_JS: &str = include_str!("../ui/icons.js");
const EDITOR_JS: &str = include_str!("../ui/editor.js");
const LAYOUT_JS: &str = include_str!("../ui/layout.js");
const APP_JS: &str = include_str!("../ui/app.js");

enum UserEvent {
    SetTheme(String),
}

struct AppState {
    store: Mutex<Store>,
    data_dir: PathBuf,
    meetings_dir: PathBuf,
    portable_mode: bool,
    proxy: EventLoopProxy<UserEvent>,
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

fn handle_request(state: &AppState, req: Request<Vec<u8>>) -> Response<Vec<u8>> {
    let method = req.method().clone();
    let path = req.uri().path().to_string();
    let query = parse_query(req.uri().query());

    // Static UI assets (embedded directly in binary)
    if method == Method::GET {
        match path.as_str() {
            "/" | "/index.html" => return text_response(StatusCode::OK, "text/html; charset=utf-8", INDEX_HTML.as_bytes().to_vec()),
            "/styles.css" => return text_response(StatusCode::OK, "text/css; charset=utf-8", STYLES_CSS.as_bytes().to_vec()),
            "/icons.js" => return text_response(StatusCode::OK, "application/javascript; charset=utf-8", ICONS_JS.as_bytes().to_vec()),
            "/editor.js" => return text_response(StatusCode::OK, "application/javascript; charset=utf-8", EDITOR_JS.as_bytes().to_vec()),
            "/layout.js" => return text_response(StatusCode::OK, "application/javascript; charset=utf-8", LAYOUT_JS.as_bytes().to_vec()),
            "/app.js" => return text_response(StatusCode::OK, "application/javascript; charset=utf-8", APP_JS.as_bytes().to_vec()),
            _ => {}
        }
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
    // Bootstrap: settings + folders + app version
    if method == Method::GET && path == "/api/bootstrap" {
        let cfg = settings::load_settings(&state.data_dir, state.portable_mode);
        let folders = state
            .store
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

    // List known people (for attendee autocomplete)
    if method == Method::GET && path == "/api/people" {
        let Ok(store) = state.store.lock() else {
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

    // List meetings (active or trashed)
    if method == Method::GET && path == "/api/meetings" {
        let folder = query.get("folder").map(String::as_str).filter(|s| !s.is_empty());
        let before_at = query.get("beforeAt").and_then(|s| s.parse::<i64>().ok());
        let before_id = query.get("beforeId").map(String::as_str).filter(|s| !s.is_empty());
        let limit = query.get("limit").and_then(|s| s.parse::<usize>().ok()).unwrap_or(40);
        let trashed = query.get("trashed").map(|s| s == "1" || s == "true").unwrap_or(false);
        let Ok(store) = state.store.lock() else {
            return json_response(StatusCode::INTERNAL_SERVER_ERROR, json!({ "error": "Database busy" }));
        };
        return match store.list_meetings(&state.meetings_dir, folder, before_at, before_id, limit, trashed) {
            Ok(cards) => json_response(StatusCode::OK, json!({ "cards": cards, "more": cards.len() == limit })),
            Err(e) => json_response(StatusCode::INTERNAL_SERVER_ERROR, json!({ "error": e.to_string() })),
        };
    }

    // Search
    if method == Method::GET && path == "/api/search" {
        let q = query.get("q").map(String::as_str).unwrap_or("");
        let folder = query.get("folder").map(String::as_str).filter(|s| !s.is_empty());
        let Ok(store) = state.store.lock() else {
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
            let Ok(store) = state.store.lock() else {
                return json_response(StatusCode::INTERNAL_SERVER_ERROR, json!({ "error": "Database busy" }));
            };
            return match store.get_meeting_detail(&state.meetings_dir, id) {
                Ok(Some(detail)) => json_response(StatusCode::OK, json!(detail)),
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
                        Ok(()) => json_response(StatusCode::OK, json!({ "ok": true })),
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
                            if let Ok(Some(detail)) = store.get_meeting_detail(&state.meetings_dir, id) {
                                if let Some(obj) = val.as_object_mut() {
                                    obj.insert("attendees".into(), json!(detail.attendees));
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
                            let detail = store.get_meeting_detail(&state.meetings_dir, id).ok().flatten();
                            json_response(StatusCode::OK, json!({
                                "ok": true,
                                "updated": updated,
                                "segments": detail.as_ref().map(|d| &d.segments),
                                "speakerOrder": detail.as_ref().map(|d| &d.speaker_order),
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
        let Ok(store) = state.store.lock() else {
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
            let today = chrono::Local::now().format("%Y-%m-%d").to_string();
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
    let db_path = data_dir.join("yogurt.db");
    let meetings_dir = data_dir.join("meetings");
    let store = Store::open(&db_path).expect("Failed to open Yogurt database");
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
        data_dir,
        meetings_dir,
        portable_mode,
        proxy,
    });

    let webview_dir = settings::resolve_webview_dir();
    let _ = fs::create_dir_all(&webview_dir);
    let mut web_context = WebContext::new(Some(webview_dir));

    let state_proto = Arc::clone(&state);
    let builder = WebViewBuilder::new_with_web_context(&mut web_context)
        .with_asynchronous_custom_protocol("yogurt".into(), move |_webview_id, request, responder| {
            let st = Arc::clone(&state_proto);
            std::thread::spawn(move || {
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
    let builder = builder.with_https_scheme(true);

    #[cfg(any(target_os = "windows", target_os = "macos"))]
    let _webview = builder.build(&window)?;
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    let _webview = {
        use tao::platform::unix::WindowExtUnix;
        use wry::WebViewBuilderExtUnix;
        let vbox = window.default_vbox().unwrap();
        builder.build_gtk(vbox)?
    };

    event_loop.run(move |event, _, control_flow| {
        *control_flow = ControlFlow::Wait;
        match event {
            Event::WindowEvent { event: WindowEvent::CloseRequested, .. } => {
                *control_flow = ControlFlow::Exit;
            }
            Event::UserEvent(UserEvent::SetTheme(theme)) => {
                window.set_theme(parse_theme(&theme));
            }
            _ => {}
        }
    });
}
