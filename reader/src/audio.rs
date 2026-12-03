use std::collections::HashSet;
use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};

const CLEAN_MIC: &str = "me-clean.wav";
const AUDIO_EXTS: &[&str] = &["ogg", "m4a", "wav"];
/// Cap single open-ended range chunk to 256 KiB so audio starts fast and keeps transient RAM tiny on slow laptops.
const MAX_CHUNK_BYTES: u64 = 256 * 1024;
/// Cap initial non-range response to 512 KiB; WebView2 streams subsequent ranges on demand.
const MAX_INITIAL_BYTES: u64 = 512 * 1024;

pub fn is_safe_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 128
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

pub fn playback_file(meetings_dir: &Path, meeting_id: &str, track: &str) -> Option<PathBuf> {
    if !is_safe_id(meeting_id) || (track != "me" && track != "them") {
        return None;
    }
    let dir = meetings_dir.join(meeting_id);
    if !dir.is_dir() {
        return None;
    }
    if track == "me" {
        let clean = dir.join(CLEAN_MIC);
        if clean.is_file() {
            return Some(clean);
        }
    }
    for ext in AUDIO_EXTS {
        let candidate = dir.join(format!("{track}.{ext}"));
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}

pub fn available_tracks(meetings_dir: &Path, meeting_id: &str) -> Vec<String> {
    let mut tracks = Vec::new();
    for track in ["me", "them"] {
        if playback_file(meetings_dir, meeting_id, track).is_some() {
            tracks.push(track.to_string());
        }
    }
    tracks
}

pub fn has_any_audio(meetings_dir: &Path, meeting_id: &str) -> bool {
    if !is_safe_id(meeting_id) {
        return false;
    }
    let dir = meetings_dir.join(meeting_id);
    if !dir.is_dir() {
        return false;
    }
    if dir.join(CLEAN_MIC).is_file() {
        return true;
    }
    for track in ["me", "them"] {
        for ext in AUDIO_EXTS {
            if dir.join(format!("{track}.{ext}")).is_file() {
                return true;
            }
        }
    }
    false
}

/// Scans `meetings_dir` once and returns all existing meeting subdirectory names so
/// `list_meetings` skips filesystem probes for meetings without an audio directory.
pub fn existing_meeting_dirs(meetings_dir: &Path) -> HashSet<String> {
    let mut out = HashSet::new();
    let Ok(entries) = fs::read_dir(meetings_dir) else {
        return out;
    };
    for entry in entries.flatten() {
        if let Ok(ft) = entry.file_type()
            && ft.is_dir()
            && let Some(name) = entry.file_name().to_str()
        {
            out.insert(name.to_string());
        }
    }
    out
}

pub fn delete_meeting_audio(meetings_dir: &Path, meeting_id: &str) -> std::io::Result<bool> {
    if !is_safe_id(meeting_id) {
        return Ok(false);
    }
    let dir = meetings_dir.join(meeting_id);
    if dir.exists() {
        fs::remove_dir_all(&dir)?;
        return Ok(true);
    }
    Ok(false)
}

pub fn mime_for_audio(path: &Path) -> &'static str {
    match path.extension().and_then(|e| e.to_str()).unwrap_or("") {
        "m4a" => "audio/mp4",
        "ogg" => "audio/ogg",
        "wav" => "audio/wav",
        _ => "application/octet-stream",
    }
}

pub struct AudioRangeResponse {
    pub status: u16,
    pub content_type: &'static str,
    pub content_range: Option<String>,
    pub body: Vec<u8>,
}

/// Parses an HTTP `Range: bytes=...` header and streams a bounded slice directly from disk.
pub fn read_audio_range(path: &Path, range_header: Option<&str>) -> std::io::Result<AudioRangeResponse> {
    let mut file = File::open(path)?;
    let size = file.metadata()?.len();
    let content_type = mime_for_audio(path);

    if size == 0 {
        return Ok(AudioRangeResponse {
            status: 200,
            content_type,
            content_range: None,
            body: Vec::new(),
        });
    }

    if let Some(raw) = range_header {
        let Some((start, end)) = parse_range(raw, size) else {
            return Ok(AudioRangeResponse {
                status: 416,
                content_type: "text/plain",
                content_range: Some(format!("bytes */{size}")),
                body: Vec::new(),
            });
        };
        let len = (end - start + 1) as usize;
        let mut buf = vec![0u8; len];
        file.seek(SeekFrom::Start(start))?;
        file.read_exact(&mut buf)?;
        return Ok(AudioRangeResponse {
            status: 206,
            content_type,
            content_range: Some(format!("bytes {start}-{end}/{size}")),
            body: buf,
        });
    }

    // Without a Range header, serve up to 512 KiB or the whole file; WebView2 sends Range on seek/play.
    let len = size.min(MAX_INITIAL_BYTES) as usize;
    let mut buf = vec![0u8; len];
    file.read_exact(&mut buf)?;
    if (len as u64) < size {
        Ok(AudioRangeResponse {
            status: 206,
            content_type,
            content_range: Some(format!("bytes 0-{}/{size}", len - 1)),
            body: buf,
        })
    } else {
        Ok(AudioRangeResponse {
            status: 200,
            content_type,
            content_range: None,
            body: buf,
        })
    }
}

fn parse_range(header: &str, size: u64) -> Option<(u64, u64)> {
    let spec = header.trim().strip_prefix("bytes=")?;
    let first = spec.split(',').next()?.trim();
    let (a, b) = first.split_once('-')?;
    if a.is_empty() && b.is_empty() {
        return None;
    }
    if a.is_empty() {
        let suffix: u64 = b.parse().ok()?;
        if suffix == 0 {
            return None;
        }
        let start = size.saturating_sub(suffix);
        return Some((start, size - 1));
    }
    let start: u64 = a.parse().ok()?;
    if start >= size {
        return None;
    }
    let end = if b.is_empty() {
        (start + MAX_CHUNK_BYTES - 1).min(size - 1)
    } else {
        let req_end: u64 = b.parse().ok()?;
        if req_end < start {
            return None;
        }
        req_end.min(size - 1).min(start + MAX_CHUNK_BYTES * 2 - 1)
    };
    Some((start, end))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn range_parsing_caps_open_ended_chunks() {
        assert_eq!(parse_range("bytes=0-", 5_000_000), Some((0, MAX_CHUNK_BYTES - 1)));
        assert_eq!(parse_range("bytes=0-100", 500), Some((0, 100)));
        assert_eq!(parse_range("bytes=-50", 500), Some((450, 499)));
        assert_eq!(parse_range("bytes=600-", 500), None);
        assert_eq!(parse_range("bytes=100-50", 500), None);
    }

    #[test]
    fn prefers_clean_mic_over_raw_me() {
        let tmp = std::env::temp_dir().join(format!("yogurt-audio-test-{}", uuid::Uuid::new_v4()));
        let mdir = tmp.join("abc-123");
        fs::create_dir_all(&mdir).unwrap();
        fs::write(mdir.join("me.ogg"), b"raw").unwrap();
        fs::write(mdir.join("them.ogg"), b"them").unwrap();
        assert_eq!(
            playback_file(&tmp, "abc-123", "me").unwrap().file_name().unwrap(),
            "me.ogg"
        );
        fs::write(mdir.join("me-clean.wav"), b"clean").unwrap();
        assert_eq!(
            playback_file(&tmp, "abc-123", "me").unwrap().file_name().unwrap(),
            "me-clean.wav"
        );
        assert_eq!(available_tracks(&tmp, "abc-123"), vec!["me", "them"]);
        let _ = fs::remove_dir_all(&tmp);
    }
}
