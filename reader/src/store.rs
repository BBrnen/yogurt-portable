use crate::audio;
use rusqlite::{Connection, OpenFlags, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

pub const FOLDER_COLORS: &[&str] = &[
    "default", "violet", "blue", "teal", "green", "amber", "orange", "rose",
];
pub const FOLDER_ICONS: &[&str] = &[
    "folder", "star", "heart", "flag", "bookmark", "briefcase", "users", "handshake",
    "message", "video", "calendar", "clock", "target", "lightbulb", "rocket", "code",
    "palette", "megaphone", "graduation", "book", "flask", "coffee", "house", "plane",
];
pub const SPEAKER_COLOR_COUNT: usize = 7;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Person {
    pub name: String,
    pub email: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderChip {
    pub id: String,
    pub name: String,
    pub icon: String,
    pub color: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Folder {
    pub id: String,
    pub name: String,
    pub icon: String,
    pub color: String,
    pub created_at: i64,
    pub count: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MeetingCard {
    pub id: String,
    pub title: String,
    pub started_at: i64,
    pub ended_at: Option<i64>,
    pub duration_ms: Option<i64>,
    pub app: Option<String>,
    pub attendees: Vec<Person>,
    pub state: String,
    pub trashed_at: Option<i64>,
    pub preview: String,
    pub folders: Vec<FolderChip>,
    pub has_audio: bool,
    pub has_summary: bool,
    pub has_transcript: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SegmentView {
    pub id: i64,
    pub track: String,
    pub start_ms: i64,
    pub end_ms: i64,
    pub text: String,
    pub speaker: Option<String>,
    pub hidden: bool,
    pub speaker_color: Option<usize>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NotesData {
    pub mine: String,
    pub enhanced: String,
    pub edited: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MeetingDetail {
    pub id: String,
    pub title: String,
    pub started_at: i64,
    pub ended_at: Option<i64>,
    pub duration_ms: Option<i64>,
    pub app: Option<String>,
    pub language: Option<String>,
    pub own_email: Option<String>,
    pub attendees: Vec<Person>,
    pub state: String,
    pub trashed_at: Option<i64>,
    pub folders: Vec<FolderChip>,
    pub notes: NotesData,
    pub segments: Vec<SegmentView>,
    pub hidden_count: usize,
    pub tracks: Vec<String>,
    pub speaker_order: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SnippetPart {
    pub text: String,
    pub hit: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchHit {
    pub meeting_id: String,
    pub title: String,
    pub started_at: i64,
    pub attendees: Vec<Person>,
    pub folder: Option<FolderChip>,
    pub source: String, // "title" | "summary" | "notes" | "transcript"
    pub parts: Vec<SnippetPart>,
}

pub fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

pub type SegmentsSnapshot = (Vec<SegmentView>, Vec<String>, usize);

pub struct Store {
    pub db: Connection,
}

impl Store {
    pub fn open(path: &Path) -> rusqlite::Result<Self> {
        if let Some(parent) = path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        let db = Connection::open(path)?;
        init_schema(&db)?;
        Ok(Self { db })
    }

    /// Opens a lightweight read-only WAL connection so concurrent searches, list loads, and
    /// meeting opens never stall behind autosave writes or backup exports.
    pub fn open_readonly(path: &Path) -> rusqlite::Result<Self> {
        let db = Connection::open_with_flags(
            path,
            OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )?;
        db.execute_batch(
            "PRAGMA busy_timeout = 5000;
             PRAGMA temp_store = MEMORY;
             PRAGMA cache_size = -2000;
             PRAGMA mmap_size = 0;
             PRAGMA query_only = ON;",
        )?;
        Ok(Self { db })
    }

    pub fn touch_last_opened(&self, id: &str) {
        if let Ok(mut stmt) = self.db.prepare_cached("UPDATE meetings SET last_opened_at = ?1 WHERE id = ?2") {
            let _ = stmt.execute(params![now_ms(), id]);
        }
    }

    pub fn list_folders(&self) -> rusqlite::Result<Vec<Folder>> {
        let mut stmt = self.db.prepare_cached(
            "SELECT sp.id, sp.name, sp.icon, sp.color, sp.created_at,
                (SELECT count(*) FROM folder_meetings x
                 JOIN meetings m ON m.id = x.meeting_id
                 WHERE x.folder_id = sp.id AND m.trashed_at IS NULL) AS cnt
             FROM folders sp
             ORDER BY coalesce(sp.position, 2147483647), sp.created_at ASC, sp.name COLLATE NOCASE ASC",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(Folder {
                id: r.get(0)?,
                name: r.get(1)?,
                icon: r.get::<_, Option<String>>(2)?.unwrap_or_else(|| "folder".into()),
                color: r.get::<_, Option<String>>(3)?.unwrap_or_else(|| "default".into()),
                created_at: r.get(4)?,
                count: r.get(5)?,
            })
        })?;
        rows.collect()
    }

    pub fn create_folder(&self, raw_name: &str, icon: &str, color: &str) -> rusqlite::Result<Folder> {
        let name = clean_folder_name(raw_name);
        if name.is_empty() {
            return Err(rusqlite::Error::InvalidParameterName("Folder name cannot be empty".into()));
        }
        let icon = if FOLDER_ICONS.contains(&icon) { icon } else { "folder" };
        let color = if FOLDER_COLORS.contains(&color) { color } else { "default" };
        let id = uuid::Uuid::new_v4().to_string();
        let created_at = now_ms();
        let next_pos: i64 = self
            .db
            .query_row("SELECT coalesce(max(position), -1) + 1 FROM folders", [], |r| r.get(0))
            .unwrap_or(0);
        self.db.execute(
            "INSERT INTO folders (id, name, created_at, icon, color, position) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![id, name, created_at, icon, color, next_pos],
        )?;
        Ok(Folder {
            id,
            name,
            icon: icon.into(),
            color: color.into(),
            created_at,
            count: 0,
        })
    }

    pub fn update_folder(
        &self,
        id: &str,
        name: Option<&str>,
        icon: Option<&str>,
        color: Option<&str>,
    ) -> rusqlite::Result<bool> {
        let mut changed = false;
        if let Some(raw) = name {
            let clean = clean_folder_name(raw);
            if !clean.is_empty() {
                changed |= self.db.execute("UPDATE folders SET name = ?1 WHERE id = ?2", params![clean, id])? > 0;
            }
        }
        if let Some(ic) = icon {
            if FOLDER_ICONS.contains(&ic) {
                changed |= self.db.execute("UPDATE folders SET icon = ?1 WHERE id = ?2", params![ic, id])? > 0;
            }
        }
        if let Some(c) = color {
            if FOLDER_COLORS.contains(&c) {
                changed |= self.db.execute("UPDATE folders SET color = ?1 WHERE id = ?2", params![c, id])? > 0;
            }
        }
        Ok(changed)
    }

    pub fn reorder_folders(&self, ids: &[String]) -> rusqlite::Result<bool> {
        self.db.execute_batch("BEGIN")?;
        let res = (|| -> rusqlite::Result<bool> {
            let mut stmt = self.db.prepare("UPDATE folders SET position = ?1 WHERE id = ?2")?;
            for (idx, id) in ids.iter().enumerate() {
                stmt.execute(params![idx as i64, id])?;
            }
            Ok(true)
        })();
        match res {
            Ok(ok) => {
                self.db.execute_batch("COMMIT")?;
                Ok(ok)
            }
            Err(e) => {
                let _ = self.db.execute_batch("ROLLBACK");
                Err(e)
            }
        }
    }

    pub fn delete_folder(&self, id: &str) -> rusqlite::Result<bool> {
        Ok(self.db.execute("DELETE FROM folders WHERE id = ?1", params![id])? > 0)
    }

    pub fn set_meeting_folder(&self, meeting_id: &str, folder_id: &str, member: bool) -> rusqlite::Result<()> {
        if member {
            self.db.execute(
                "INSERT OR IGNORE INTO folder_meetings (folder_id, meeting_id, added_at) VALUES (?1, ?2, ?3)",
                params![folder_id, meeting_id, now_ms()],
            )?;
        } else {
            self.db.execute(
                "DELETE FROM folder_meetings WHERE folder_id = ?1 AND meeting_id = ?2",
                params![folder_id, meeting_id],
            )?;
        }
        Ok(())
    }

    pub fn set_meetings_folder(&self, meeting_ids: &[String], folder_id: &str, member: bool) -> rusqlite::Result<()> {
        let at = now_ms();
        self.db.execute_batch("BEGIN")?;
        let res = (|| -> rusqlite::Result<()> {
            for mid in meeting_ids {
                if member {
                    self.db.execute(
                        "INSERT OR IGNORE INTO folder_meetings (folder_id, meeting_id, added_at) VALUES (?1, ?2, ?3)",
                        params![folder_id, mid, at],
                    )?;
                } else {
                    self.db.execute(
                        "DELETE FROM folder_meetings WHERE folder_id = ?1 AND meeting_id = ?2",
                        params![folder_id, mid],
                    )?;
                }
            }
            Ok(())
        })();
        match res {
            Ok(()) => {
                self.db.execute_batch("COMMIT")?;
                Ok(())
            }
            Err(e) => {
                let _ = self.db.execute_batch("ROLLBACK");
                Err(e)
            }
        }
    }

    pub fn create_meeting(&self, raw_title: Option<&str>, folder_id: Option<&str>) -> rusqlite::Result<String> {
        let title = raw_title
            .map(|t| t.split_whitespace().collect::<Vec<_>>().join(" "))
            .filter(|t| !t.is_empty())
            .unwrap_or_else(|| "Meeting".to_string())
            .chars()
            .take(200)
            .collect::<String>();
        let id = uuid::Uuid::new_v4().to_string();
        let started_at = now_ms();
        self.db.execute(
            "INSERT INTO meetings (id, title, started_at, ended_at, attendees, state, title_source, keep_attendees)
             VALUES (?1, ?2, ?3, ?3, '[]', 'done', 'user', 1)",
            params![id, title, started_at],
        )?;
        self.db.execute(
            "INSERT INTO notes (meeting_id, mine, enhanced, edited) VALUES (?1, '', NULL, 0)",
            params![id],
        )?;
        if let Some(fid) = folder_id.filter(|s| !s.is_empty()) {
            let _ = self.set_meeting_folder(&id, fid, true);
        }
        Ok(id)
    }

    pub fn list_meetings(
        &self,
        meetings_dir: &Path,
        folder_id: Option<&str>,
        before_at: Option<i64>,
        before_id: Option<&str>,
        limit: usize,
        trashed: bool,
    ) -> rusqlite::Result<Vec<MeetingCard>> {
        let limit = limit.clamp(1, 200) as i64;

        let mut sql = String::from(
            "SELECT m.id, m.title, m.started_at, m.ended_at, m.duration_ms, m.app, m.attendees, m.state, m.trashed_at,
                    substr(coalesce(n.mine, ''), 1, 1024),
                    substr(coalesce(n.enhanced, ''), 1, 1024),
                    (length(trim(coalesce(n.enhanced, ''))) > 0) AS has_sum,
                    EXISTS(SELECT 1 FROM segments s WHERE s.meeting_id = m.id AND s.hidden = 0) AS has_tr
             FROM meetings m
             LEFT JOIN notes n ON n.meeting_id = m.id ",
        );
        let mut params_vec: Vec<rusqlite::types::Value> = Vec::new();
        if let Some(fid) = folder_id {
            sql.push_str("JOIN folder_meetings fm ON fm.meeting_id = m.id AND fm.folder_id = ? ");
            params_vec.push(fid.to_string().into());
        }
        if trashed {
            sql.push_str("WHERE m.trashed_at IS NOT NULL ");
        } else {
            sql.push_str("WHERE m.trashed_at IS NULL ");
        }
        if let (Some(at), Some(id)) = (before_at, before_id) {
            sql.push_str("AND (m.started_at < ? OR (m.started_at = ? AND m.id < ?)) ");
            params_vec.push(at.into());
            params_vec.push(at.into());
            params_vec.push(id.to_string().into());
        }
        if trashed {
            sql.push_str("ORDER BY m.trashed_at DESC, m.started_at DESC LIMIT ?");
        } else {
            sql.push_str("ORDER BY m.started_at DESC, m.id DESC LIMIT ?");
        }
        params_vec.push(limit.into());

        struct RawMeetingRow {
            id: String,
            title: String,
            started_at: i64,
            ended_at: Option<i64>,
            duration_ms: Option<i64>,
            app: Option<String>,
            attendees_raw: String,
            state: String,
            trashed_at: Option<i64>,
            mine_head: String,
            enh_head: String,
            has_summary: bool,
            has_transcript: bool,
        }
        let mut stmt = self.db.prepare_cached(&sql)?;
        let raw_rows: Vec<RawMeetingRow> = stmt
            .query_map(rusqlite::params_from_iter(params_vec), |r| {
                Ok(RawMeetingRow {
                    id: r.get(0)?,
                    title: r.get(1)?,
                    started_at: r.get(2)?,
                    ended_at: r.get(3)?,
                    duration_ms: r.get(4)?,
                    app: r.get(5)?,
                    attendees_raw: r.get(6)?,
                    state: r.get(7)?,
                    trashed_at: r.get(8)?,
                    mine_head: r.get(9)?,
                    enh_head: r.get(10)?,
                    has_summary: r.get::<_, i64>(11)? != 0,
                    has_transcript: r.get::<_, i64>(12)? != 0,
                })
            })?
            .collect::<rusqlite::Result<_>>()?;

        if raw_rows.is_empty() {
            return Ok(Vec::new());
        }

        let need_people = raw_rows.iter().any(|r| {
            let a = r.attendees_raw.trim();
            !a.is_empty() && a != "[]"
        });
        let people_map = if need_people {
            self.load_people_map()?
        } else {
            HashMap::new()
        };

        let page_ids: Vec<&str> = raw_rows.iter().map(|r| r.id.as_str()).collect();
        let folder_links = self.load_folder_links_for(&page_ids)?;

        let existing_dirs = if meetings_dir.as_os_str().is_empty() {
            None
        } else {
            Some(audio::existing_meeting_dirs(meetings_dir))
        };

        let mut out = Vec::with_capacity(raw_rows.len());
        for row in raw_rows {
            let attendees = resolve_attendees(&row.attendees_raw, &people_map);
            let enh_opt = if row.enh_head.trim().is_empty() { None } else { Some(row.enh_head.as_str()) };
            let preview = preview_of(enh_opt, &row.mine_head);
            let folders = folder_links.get(&row.id).cloned().unwrap_or_default();
            let has_audio = match &existing_dirs {
                Some(dirs) if dirs.contains(&row.id) => audio::has_any_audio(meetings_dir, &row.id),
                _ => false,
            };
            out.push(MeetingCard {
                id: row.id,
                title: row.title,
                started_at: row.started_at,
                ended_at: row.ended_at,
                duration_ms: row.duration_ms,
                app: row.app,
                attendees,
                state: row.state,
                trashed_at: row.trashed_at,
                preview,
                folders,
                has_audio,
                has_summary: row.has_summary,
                has_transcript: row.has_transcript,
            });
        }
        Ok(out)
    }

    pub fn get_meeting_folders(&self, id: &str) -> rusqlite::Result<Vec<FolderChip>> {
        let mut folders_stmt = self.db.prepare_cached(
            "SELECT f.id, f.name, f.icon, f.color
             FROM folders f
             JOIN folder_meetings fm ON fm.folder_id = f.id
             WHERE fm.meeting_id = ?1
             ORDER BY f.name COLLATE NOCASE ASC",
        )?;
        let rows = folders_stmt.query_map(params![id], |r| {
            Ok(FolderChip {
                id: r.get(0)?,
                name: r.get(1)?,
                icon: r.get::<_, Option<String>>(2)?.unwrap_or_else(|| "folder".into()),
                color: r.get::<_, Option<String>>(3)?.unwrap_or_else(|| "default".into()),
            })
        })?;
        rows.collect()
    }

    pub fn get_meeting_attendees(&self, id: &str) -> rusqlite::Result<Option<Vec<Person>>> {
        let mut stmt = self.db.prepare_cached("SELECT attendees FROM meetings WHERE id = ?1")?;
        let Some(att_raw) = stmt.query_row(params![id], |r| r.get::<_, String>(0)).optional()? else {
            return Ok(None);
        };
        if att_raw.trim() == "[]" || att_raw.trim().is_empty() {
            return Ok(Some(Vec::new()));
        }
        let people_map = self.load_people_map()?;
        Ok(Some(resolve_attendees(&att_raw, &people_map)))
    }

    pub fn get_meeting_segments_and_speakers(&self, id: &str) -> rusqlite::Result<Option<SegmentsSnapshot>> {
        struct RawSeg {
            id: i64,
            track: String,
            start_ms: i64,
            end_ms: i64,
            text: String,
            speaker: Option<String>,
            hidden: bool,
        }
        let mut ostmt = self.db.prepare_cached("SELECT coalesce(speaker_order, '[]') FROM meetings WHERE id = ?1")?;
        let Some(speaker_order_raw) = ostmt.query_row(params![id], |r| r.get::<_, String>(0)).optional()? else {
            return Ok(None);
        };
        let mut order: Vec<String> = serde_json::from_str(&speaker_order_raw).unwrap_or_default();

        let mut seg_stmt = self.db.prepare_cached(
            "SELECT id, track, start_ms, end_ms, text, speaker, coalesce(hidden, 0)
             FROM segments
             WHERE meeting_id = ?1
             ORDER BY start_ms ASC, id ASC",
        )?;
        let raw_segments: Vec<RawSeg> = seg_stmt
            .query_map(params![id], |r| {
                Ok(RawSeg {
                    id: r.get(0)?,
                    track: r.get(1)?,
                    start_ms: r.get(2)?,
                    end_ms: r.get(3)?,
                    text: r.get(4)?,
                    speaker: r.get(5)?,
                    hidden: r.get::<_, i64>(6)? != 0,
                })
            })?
            .collect::<rusqlite::Result<_>>()?;

        let mut order_index: HashMap<String, usize> = HashMap::with_capacity(order.len() + 4);
        for (idx, name) in order.iter().enumerate() {
            order_index.entry(name.clone()).or_insert(idx);
        }
        for seg in &raw_segments {
            if !seg.hidden && seg.track == "them"
                && let Some(name) = seg.speaker.as_deref().map(str::trim).filter(|s| !s.is_empty())
                && !order_index.contains_key(name)
            {
                let idx = order.len();
                order.push(name.to_string());
                order_index.insert(name.to_string(), idx);
            }
        }

        let mut hidden_count = 0usize;
        let mut segments = Vec::with_capacity(raw_segments.len());
        for seg in raw_segments {
            if seg.hidden {
                hidden_count += 1;
            }
            let speaker_color = if seg.track == "them" {
                seg.speaker
                    .as_deref()
                    .and_then(|s| order_index.get(s))
                    .map(|idx| idx % SPEAKER_COLOR_COUNT)
            } else {
                None
            };
            segments.push(SegmentView {
                id: seg.id,
                track: seg.track,
                start_ms: seg.start_ms,
                end_ms: seg.end_ms,
                text: seg.text,
                speaker: seg.speaker,
                hidden: seg.hidden,
                speaker_color,
            });
        }
        Ok(Some((segments, order, hidden_count)))
    }

    pub fn get_meeting_detail(&self, meetings_dir: &Path, id: &str) -> rusqlite::Result<Option<MeetingDetail>> {
        let mut stmt = self.db.prepare_cached(
            "SELECT m.id, m.title, m.started_at, m.ended_at, m.duration_ms, m.app, m.language,
                    m.attendees, m.state, m.trashed_at,
                    coalesce(n.mine, ''), coalesce(n.enhanced, ''), coalesce(n.edited, 0),
                    m.own_email
             FROM meetings m
             LEFT JOIN notes n ON n.meeting_id = m.id
             WHERE m.id = ?1",
        )?;
        let row = stmt
            .query_row(params![id], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, i64>(2)?,
                    r.get::<_, Option<i64>>(3)?,
                    r.get::<_, Option<i64>>(4)?,
                    r.get::<_, Option<String>>(5)?,
                    r.get::<_, Option<String>>(6)?,
                    r.get::<_, String>(7)?,
                    r.get::<_, String>(8)?,
                    r.get::<_, Option<i64>>(9)?,
                    r.get::<_, String>(10)?,
                    r.get::<_, String>(11)?,
                    r.get::<_, i64>(12)? != 0,
                    r.get::<_, Option<String>>(13)?,
                ))
            })
            .optional()?;

        let Some((id, title, started_at, ended_at, duration_ms, app, language, attendees_raw, state, trashed_at, mine, enhanced, edited, own_email)) = row else {
            return Ok(None);
        };

        let attendees = if attendees_raw.trim() == "[]" || attendees_raw.trim().is_empty() {
            Vec::new()
        } else {
            let people_map = self.load_people_map()?;
            resolve_attendees(&attendees_raw, &people_map)
        };

        let folders = self.get_meeting_folders(&id)?;
        let (segments, order, hidden_count) = self
            .get_meeting_segments_and_speakers(&id)?
            .unwrap_or_else(|| (Vec::new(), Vec::new(), 0));
        let tracks = audio::available_tracks(meetings_dir, &id);

        Ok(Some(MeetingDetail {
            id,
            title,
            started_at,
            ended_at,
            duration_ms,
            app,
            language,
            own_email,
            attendees,
            state,
            trashed_at,
            folders,
            notes: NotesData { mine, enhanced, edited },
            segments,
            hidden_count,
            tracks,
            speaker_order: order,
        }))
    }

    // --- Attendees / People editing (parity with Yogurt's People popover & store.ts) ---

    pub fn list_people(&self) -> rusqlite::Result<Vec<Person>> {
        let people_map = self.load_people_map()?;
        let mut seen = HashSet::new();
        let mut out = Vec::new();
        let mut stmt = self.db.prepare(
            "SELECT attendees FROM meetings WHERE trashed_at IS NULL ORDER BY started_at DESC, id DESC",
        )?;
        let rows = stmt.query_map([], |r| r.get::<_, String>(0))?;
        for raw in rows.flatten() {
            for p in resolve_attendees(&raw, &people_map) {
                let key = person_key(&p);
                if !key.is_empty() && seen.insert(key) {
                    out.push(p);
                }
            }
        }
        // Also include anyone recorded in the people table
        let mut p_stmt = self.db.prepare("SELECT email, display_name, seen_names FROM people ORDER BY last_seen DESC")?;
        let p_rows = p_stmt.query_map([], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?, r.get::<_, String>(2)?))
        })?;
        for row in p_rows.flatten() {
            let (email, display, seen_raw) = row;
            let key = format!("email:{}", email.trim().to_lowercase());
            if seen.insert(key) {
                let seen_names: Vec<String> = serde_json::from_str(&seen_raw).unwrap_or_default();
                let name = display
                    .filter(|s| !s.trim().is_empty())
                    .or_else(|| seen_names.into_iter().find(|n| !n.trim().is_empty()))
                    .unwrap_or_else(|| email.clone());
                out.push(Person { name, email: Some(email) });
            }
        }
        Ok(out)
    }

    fn remember_person(&self, person: &Person) -> rusqlite::Result<()> {
        let Some(raw_email) = person.email.as_deref() else { return Ok(()); };
        let Some(email) = normalize_email(raw_email) else { return Ok(()); };
        let now = now_ms();
        let existing: Option<String> = self
            .db
            .query_row("SELECT seen_names FROM people WHERE email = ?1", params![email], |r| r.get(0))
            .optional()?;
        let mut seen: Vec<String> = existing
            .as_deref()
            .and_then(|s| serde_json::from_str(s).ok())
            .unwrap_or_default();
        if !person.name.trim().is_empty() && !seen.iter().any(|n| n == &person.name) {
            seen.push(person.name.clone());
        }
        let seen_json = serde_json::to_string(&seen).unwrap_or_else(|_| "[]".into());
        self.db.execute(
            "INSERT INTO people (email, display_name, seen_names, first_seen, last_seen)
             VALUES (?1, NULL, ?2, ?3, ?3)
             ON CONFLICT(email) DO UPDATE SET
               seen_names = excluded.seen_names,
               first_seen = min(people.first_seen, excluded.first_seen),
               last_seen = max(people.last_seen, excluded.last_seen)",
            params![email, seen_json, now],
        )?;
        Ok(())
    }

    pub fn add_attendee(&self, meeting_id: &str, raw_name: &str, raw_email: Option<&str>, index: Option<usize>) -> rusqlite::Result<bool> {
        let name = clean_short(raw_name, 200);
        let email = raw_email.and_then(normalize_email);
        if name.is_empty() && email.is_none() {
            return Ok(false);
        }
        let final_name = if name.is_empty() { email.clone().unwrap_or_default() } else { name };
        let Some(att_raw) = self
            .db
            .query_row("SELECT attendees FROM meetings WHERE id = ?1", params![meeting_id], |r| r.get::<_, String>(0))
            .optional()?
        else {
            return Ok(false);
        };
        let mut people: Vec<Person> = serde_json::from_str(&att_raw).unwrap_or_default();
        let new_person = Person { name: final_name, email };
        let key = person_key(&new_person);
        if people.iter().any(|p| person_key(p) == key) {
            return Ok(true);
        }
        if people.len() >= 100 {
            return Ok(false);
        }
        let pos = index.map(|i| i.min(people.len())).unwrap_or(people.len());
        self.remember_person(&new_person)?;
        people.insert(pos, new_person);
        let json = serde_json::to_string(&people).unwrap_or_else(|_| "[]".into());
        self.db.execute(
            "UPDATE meetings SET attendees = ?1, keep_attendees = 1 WHERE id = ?2",
            params![json, meeting_id],
        )?;
        Ok(true)
    }

    pub fn remove_attendee(&self, meeting_id: &str, index: usize) -> rusqlite::Result<Option<Person>> {
        let Some(att_raw) = self
            .db
            .query_row("SELECT attendees FROM meetings WHERE id = ?1", params![meeting_id], |r| r.get::<_, String>(0))
            .optional()?
        else {
            return Ok(None);
        };
        let mut people: Vec<Person> = serde_json::from_str(&att_raw).unwrap_or_default();
        if index >= people.len() {
            return Ok(None);
        }
        let people_map = self.load_people_map()?;
        let mut removed = people.remove(index);
        if let Some(em) = removed.email.as_deref() {
            if let Some(display) = people_map.get(&em.trim().to_lowercase()) {
                removed.name = display.clone();
            }
        }
        let json = serde_json::to_string(&people).unwrap_or_else(|_| "[]".into());
        self.db.execute(
            "UPDATE meetings SET attendees = ?1, keep_attendees = 1 WHERE id = ?2",
            params![json, meeting_id],
        )?;
        Ok(Some(removed))
    }

    pub fn rename_attendee(
        &self,
        meeting_id: &str,
        index: usize,
        raw_name: &str,
        raw_email: Option<&str>,
    ) -> rusqlite::Result<bool> {
        let name = clean_short(raw_name, 200);
        if name.is_empty() {
            return Ok(false);
        }
        let Some(att_raw) = self
            .db
            .query_row("SELECT attendees FROM meetings WHERE id = ?1", params![meeting_id], |r| r.get::<_, String>(0))
            .optional()?
        else {
            return Ok(false);
        };
        let mut people: Vec<Person> = serde_json::from_str(&att_raw).unwrap_or_default();
        if index >= people.len() {
            return Ok(false);
        }
        let prev_email = people[index].email.as_deref().and_then(normalize_email);
        let next_email = match raw_email {
            None => None,
            Some(s) if s.trim().is_empty() => None,
            Some(s) => match normalize_email(s) {
                Some(valid) if valid.len() <= 200 => Some(valid),
                _ => return Ok(false),
            },
        };

        let changed_email = next_email != prev_email;
        if let Some(em) = &next_email {
            let p = Person { name: name.clone(), email: Some(em.clone()) };
            self.remember_person(&p)?;
            self.db.execute("UPDATE people SET display_name = ?1 WHERE email = ?2", params![name, em])?;
        }
        if next_email.is_none() || changed_email {
            if let Some(em) = &next_email {
                let duplicate = people.iter().enumerate().any(|(i, p)| {
                    i != index && p.email.as_deref().and_then(normalize_email).as_deref() == Some(em.as_str())
                });
                if duplicate {
                    people.remove(index);
                } else {
                    people[index] = Person { name, email: Some(em.clone()) };
                }
            } else {
                people[index] = Person { name, email: None };
            }
            let json = serde_json::to_string(&people).unwrap_or_else(|_| "[]".into());
            self.db.execute(
                "UPDATE meetings SET attendees = ?1, keep_attendees = 1 WHERE id = ?2",
                params![json, meeting_id],
            )?;
        } else {
            // Keep meeting row's stored name fresh too while updating display_name in people
            people[index].name = name;
            let json = serde_json::to_string(&people).unwrap_or_else(|_| "[]".into());
            self.db.execute(
                "UPDATE meetings SET attendees = ?1, keep_attendees = 1 WHERE id = ?2",
                params![json, meeting_id],
            )?;
        }
        Ok(true)
    }

    // --- Transcript inline editing (text, delete/restore line, speaker rename, hidden echo) ---

    pub fn update_segment_text(&self, meeting_id: &str, seg_id: i64, raw_text: &str) -> rusqlite::Result<bool> {
        let text = raw_text.replace(['\r', '\n'], " ");
        let trimmed = text.trim();
        if trimmed.is_empty() {
            return Ok(false);
        }
        Ok(self.db.execute(
            "UPDATE segments SET text = ?1 WHERE id = ?2 AND meeting_id = ?3",
            params![trimmed, seg_id, meeting_id],
        )? > 0)
    }

    pub fn delete_segment(&self, meeting_id: &str, seg_id: i64) -> rusqlite::Result<Option<SegmentView>> {
        let existing = self
            .db
            .query_row(
                "SELECT id, track, start_ms, end_ms, text, speaker, coalesce(hidden, 0)
                 FROM segments WHERE id = ?1 AND meeting_id = ?2",
                params![seg_id, meeting_id],
                |r| {
                    Ok(SegmentView {
                        id: r.get(0)?,
                        track: r.get(1)?,
                        start_ms: r.get(2)?,
                        end_ms: r.get(3)?,
                        text: r.get(4)?,
                        speaker: r.get(5)?,
                        hidden: r.get::<_, i64>(6)? != 0,
                        speaker_color: None,
                    })
                },
            )
            .optional()?;
        let Some(seg) = existing else {
            return Ok(None);
        };
        self.db.execute(
            "DELETE FROM segments WHERE id = ?1 AND meeting_id = ?2",
            params![seg_id, meeting_id],
        )?;
        Ok(Some(seg))
    }

    pub fn restore_segment(
        &self,
        meeting_id: &str,
        track: &str,
        start_ms: i64,
        end_ms: i64,
        text: &str,
        speaker: Option<&str>,
        hidden: bool,
    ) -> rusqlite::Result<SegmentView> {
        let track = if track == "me" { "me" } else { "them" };
        let clean_speaker = speaker.map(|s| clean_short(s, 120)).filter(|s| !s.is_empty());
        self.db.execute(
            "INSERT INTO segments (meeting_id, track, start_ms, end_ms, text, speaker, hidden)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![meeting_id, track, start_ms, end_ms, text, clean_speaker, if hidden { 1 } else { 0 }],
        )?;
        let id = self.db.last_insert_rowid();
        if hidden {
            let _ = self.db.execute(
                "INSERT INTO segments_fts(segments_fts, rowid, text) VALUES ('delete', ?1, ?2)",
                params![id, text],
            );
        }
        Ok(SegmentView {
            id,
            track: track.into(),
            start_ms,
            end_ms,
            text: text.into(),
            speaker: clean_speaker,
            hidden,
            speaker_color: None,
        })
    }

    pub fn set_segment_hidden(&self, meeting_id: &str, seg_id: i64, hidden: bool) -> rusqlite::Result<bool> {
        let row: Option<(String, i64)> = self
            .db
            .query_row(
                "SELECT text, coalesce(hidden, 0) FROM segments WHERE id = ?1 AND meeting_id = ?2",
                params![seg_id, meeting_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        let Some((text, cur_hidden)) = row else {
            return Ok(false);
        };
        let want = if hidden { 1 } else { 0 };
        if cur_hidden == want {
            return Ok(true);
        }
        self.db.execute(
            "UPDATE segments SET hidden = ?1, echo_confident = 0 WHERE id = ?2 AND meeting_id = ?3",
            params![want, seg_id, meeting_id],
        )?;
        if hidden {
            let _ = self.db.execute(
                "INSERT INTO segments_fts(segments_fts, rowid, text) VALUES ('delete', ?1, ?2)",
                params![seg_id, text],
            );
        } else {
            let _ = self.db.execute(
                "INSERT INTO segments_fts(rowid, text) VALUES (?1, ?2)",
                params![seg_id, text],
            );
        }
        Ok(true)
    }

    pub fn rename_speaker(
        &self,
        meeting_id: &str,
        track: &str,
        old_speaker: Option<&str>,
        new_speaker: Option<&str>,
        segment_ids: Option<&[i64]>,
    ) -> rusqlite::Result<usize> {
        let clean_new = new_speaker.map(|s| clean_short(s, 120)).filter(|s| !s.is_empty());
        let updated = if let Some(ids) = segment_ids {
            let mut count = 0usize;
            self.db.execute_batch("BEGIN")?;
            let res = (|| -> rusqlite::Result<usize> {
                let mut stmt = self.db.prepare(
                    "UPDATE segments SET speaker = ?1 WHERE id = ?2 AND meeting_id = ?3",
                )?;
                for id in ids {
                    count += stmt.execute(params![clean_new, id, meeting_id])?;
                }
                Ok(count)
            })();
            match res {
                Ok(c) => {
                    self.db.execute_batch("COMMIT")?;
                    c
                }
                Err(e) => {
                    let _ = self.db.execute_batch("ROLLBACK");
                    return Err(e);
                }
            }
        } else if let Some(old) = old_speaker.filter(|s| !s.trim().is_empty()) {
            self.db.execute(
                "UPDATE segments SET speaker = ?1 WHERE meeting_id = ?2 AND track = ?3 AND speaker = ?4",
                params![clean_new, meeting_id, track, old],
            )?
        } else {
            self.db.execute(
                "UPDATE segments SET speaker = ?1 WHERE meeting_id = ?2 AND track = ?3 AND (speaker IS NULL OR trim(speaker) = '')",
                params![clean_new, meeting_id, track],
            )?
        };

        // Keep speaker_order color slot consistent when renaming a speaker across the meeting
        if track == "them" {
            if let Ok(raw_order) = self.db.query_row(
                "SELECT coalesce(speaker_order, '[]') FROM meetings WHERE id = ?1",
                params![meeting_id],
                |r| r.get::<_, String>(0),
            ) {
                let mut order: Vec<String> = serde_json::from_str(&raw_order).unwrap_or_default();
                let mut changed = false;
                if segment_ids.is_none() {
                    if let (Some(old), Some(new_name)) = (old_speaker.filter(|s| !s.trim().is_empty()), clean_new.as_deref()) {
                        if let Some(pos) = order.iter().position(|x| x == old) {
                            if !order.iter().any(|x| x == new_name) {
                                order[pos] = new_name.to_string();
                                changed = true;
                            }
                        } else if !order.iter().any(|x| x == new_name) {
                            order.push(new_name.to_string());
                            changed = true;
                        }
                    }
                } else if let Some(new_name) = clean_new.as_deref() {
                    if !order.iter().any(|x| x == new_name) {
                        order.push(new_name.to_string());
                        changed = true;
                    }
                }
                if changed {
                    let json = serde_json::to_string(&order).unwrap_or_else(|_| "[]".into());
                    let _ = self.db.execute(
                        "UPDATE meetings SET speaker_order = ?1 WHERE id = ?2",
                        params![json, meeting_id],
                    );
                }
            }
        }
        Ok(updated)
    }

    pub fn save_notes(&self, meeting_id: &str, side: &str, content: &str) -> rusqlite::Result<bool> {
        let exists: Option<i64> = self
            .db
            .query_row("SELECT 1 FROM meetings WHERE id = ?1", params![meeting_id], |r| r.get(0))
            .optional()?;
        if exists.is_none() {
            return Ok(false);
        }
        let has_note: Option<i64> = self
            .db
            .query_row("SELECT id FROM notes WHERE meeting_id = ?1", params![meeting_id], |r| r.get(0))
            .optional()?;
        match side {
            "mine" => {
                if has_note.is_some() {
                    self.db.execute("UPDATE notes SET mine = ?1 WHERE meeting_id = ?2", params![content, meeting_id])?;
                } else {
                    self.db.execute("INSERT INTO notes (meeting_id, mine, enhanced, edited) VALUES (?1, ?2, NULL, 0)", params![meeting_id, content])?;
                }
                Ok(true)
            }
            "enhanced" => {
                if has_note.is_some() {
                    self.db.execute("UPDATE notes SET enhanced = ?1, edited = 1 WHERE meeting_id = ?2", params![content, meeting_id])?;
                } else {
                    self.db.execute("INSERT INTO notes (meeting_id, mine, enhanced, edited) VALUES (?1, '', ?2, 1)", params![meeting_id, content])?;
                }
                Ok(true)
            }
            _ => Ok(false),
        }
    }

    pub fn rename_meeting(&self, id: &str, raw_title: &str) -> rusqlite::Result<bool> {
        let title = raw_title.split_whitespace().collect::<Vec<_>>().join(" ");
        if title.is_empty() {
            return Ok(false);
        }
        Ok(self.db.execute(
            "UPDATE meetings SET title = ?1, title_source = 'user' WHERE id = ?2",
            params![title, id],
        )? > 0)
    }

    pub fn trash_meeting(&self, id: &str) -> rusqlite::Result<bool> {
        Ok(self.db.execute(
            "UPDATE meetings SET trashed_at = ?1 WHERE id = ?2 AND trashed_at IS NULL",
            params![now_ms(), id],
        )? > 0)
    }

    pub fn restore_meeting(&self, id: &str) -> rusqlite::Result<bool> {
        Ok(self.db.execute(
            "UPDATE meetings SET trashed_at = NULL WHERE id = ?1 AND trashed_at IS NOT NULL",
            params![id],
        )? > 0)
    }

    pub fn delete_meeting_forever(&self, id: &str, meetings_dir: &Path) -> rusqlite::Result<bool> {
        let deleted = self.db.execute("DELETE FROM meetings WHERE id = ?1", params![id])? > 0;
        if deleted {
            let _ = audio::delete_meeting_audio(meetings_dir, id);
        }
        Ok(deleted)
    }

    pub fn empty_trash(&self, meetings_dir: &Path) -> rusqlite::Result<usize> {
        let mut stmt = self.db.prepare("SELECT id FROM meetings WHERE trashed_at IS NOT NULL")?;
        let ids: Vec<String> = stmt.query_map([], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?;
        let count = ids.len();
        self.db.execute("DELETE FROM meetings WHERE trashed_at IS NOT NULL", [])?;
        for id in ids {
            let _ = audio::delete_meeting_audio(meetings_dir, &id);
        }
        Ok(count)
    }

    pub fn search(&self, raw_query: &str, folder_id: Option<&str>, limit: usize) -> rusqlite::Result<Vec<SearchHit>> {
        let query = raw_query.trim();
        let limit = limit.clamp(1, 100);

        if query.is_empty() {
            // Return recent 8 meetings when search opens empty (no duplicate people/folder queries)
            let recent = self.list_meetings(Path::new(""), folder_id, None, None, 8, false)?;
            return Ok(recent
                .into_iter()
                .map(|c| SearchHit {
                    meeting_id: c.id,
                    title: c.title,
                    started_at: c.started_at,
                    attendees: c.attendees,
                    folder: c.folders.into_iter().next(),
                    source: "recent".into(),
                    parts: if c.preview.is_empty() { vec![] } else { vec![SnippetPart { text: c.preview, hit: false }] },
                })
                .collect());
        }

        let people_map = self.load_people_map()?;
        let allowed_ids: Option<HashSet<String>> = if let Some(fid) = folder_id {
            let mut s = self.db.prepare_cached("SELECT meeting_id FROM folder_meetings WHERE folder_id = ?1")?;
            let set: HashSet<String> = s.query_map(params![fid], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?;
            Some(set)
        } else {
            None
        };

        let mut seen = HashSet::new();
        let mut hits: Vec<SearchHit> = Vec::new();
        let query_lower = query.to_lowercase();
        let like_pat = format!("%{query_lower}%");

        // Pre-index emails whose overridden display_name matches query so title/attendee scan skips JSON parsing on non-matches
        let matching_display_emails: Vec<&str> = people_map
            .iter()
            .filter(|(_, disp)| disp.to_lowercase().contains(&query_lower))
            .map(|(em, _)| em.as_str())
            .collect();

        // 1. Title & attendee matches first (highest signal)
        {
            let mut stmt = self.db.prepare_cached(
                "SELECT id, title, started_at, attendees FROM meetings
                 WHERE trashed_at IS NULL
                 ORDER BY started_at DESC",
            )?;
            let rows = stmt.query_map([], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, i64>(2)?, r.get::<_, String>(3)?))
            })?;
            for row in rows {
                let (id, title, started_at, att_raw) = row?;
                if let Some(allow) = &allowed_ids {
                    if !allow.contains(&id) { continue; }
                }
                let title_hit = title.to_lowercase().contains(&query_lower);
                let att_trimmed = att_raw.trim();
                let maybe_att_hit = if att_trimmed.is_empty() || att_trimmed == "[]" {
                    false
                } else {
                    let att_lower = att_trimmed.to_lowercase();
                    att_lower.contains(&query_lower)
                        || matching_display_emails.iter().any(|em| att_lower.contains(em))
                };
                if !title_hit && !maybe_att_hit {
                    continue;
                }
                let attendees = resolve_attendees(&att_raw, &people_map);
                let person_hit = maybe_att_hit && attendees.iter().any(|p| {
                    p.name.to_lowercase().contains(&query_lower)
                        || p.email.as_deref().map(|e| e.to_lowercase().contains(&query_lower)).unwrap_or(false)
                });
                if title_hit || person_hit {
                    seen.insert(id.clone());
                    let snippet = if title_hit {
                        highlight_substring(&title, query)
                    } else {
                        let names = attendees.iter().map(|p| p.name.as_str()).collect::<Vec<_>>().join(", ");
                        highlight_substring(&names, query)
                    };
                    hits.push(SearchHit {
                        meeting_id: id,
                        title,
                        started_at,
                        attendees,
                        folder: None,
                        source: "title".into(),
                        parts: snippet,
                    });
                    if hits.len() >= limit {
                        break;
                    }
                }
            }
        }

        // 2. FTS5 search on notes (Summary + My Notes)
        let fts_opt = build_fts_query(query);
        if hits.len() < limit {
            if let Some(fts) = &fts_opt {
                let mut stmt = self.db.prepare_cached(
                    "SELECT m.id, m.title, m.started_at, m.attendees,
                            snippet(notes_fts, 1, '\x02', '\x03', '…', 20) AS s_enh,
                            snippet(notes_fts, 0, '\x02', '\x03', '…', 20) AS s_mine
                     FROM notes_fts
                     JOIN notes n ON n.id = notes_fts.rowid
                     JOIN meetings m ON m.id = n.meeting_id
                     WHERE notes_fts MATCH ?1 AND m.trashed_at IS NULL
                     ORDER BY bm25(notes_fts), m.started_at DESC
                     LIMIT ?2",
                )?;
                if let Ok(rows) = stmt.query_map(params![fts, (limit * 2) as i64], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, i64>(2)?,
                        r.get::<_, String>(3)?,
                        r.get::<_, Option<String>>(4)?,
                        r.get::<_, Option<String>>(5)?,
                    ))
                }) {
                    for row in rows.flatten() {
                        let (id, title, started_at, att_raw, s_enh, s_mine) = row;
                        if seen.contains(&id) { continue; }
                        if let Some(allow) = &allowed_ids { if !allow.contains(&id) { continue; } }
                        let (source, raw_snip) = if s_enh.as_deref().map(|s| s.contains('\x02')).unwrap_or(false) {
                            ("summary", s_enh.unwrap_or_default())
                        } else {
                            ("notes", s_mine.or(s_enh).unwrap_or_default())
                        };
                        seen.insert(id.clone());
                        let attendees = resolve_attendees(&att_raw, &people_map);
                        hits.push(SearchHit {
                            meeting_id: id,
                            title,
                            started_at,
                            attendees,
                            folder: None,
                            source: source.into(),
                            parts: parse_fts_snippet(&raw_snip),
                        });
                        if hits.len() >= limit { break; }
                    }
                }

                // 3. FTS5 search on transcript segments (deduplicated per meeting in Rust)
                if hits.len() < limit {
                    let mut seg_stmt = self.db.prepare_cached(
                        "SELECT m.id, m.title, m.started_at, m.attendees,
                                snippet(segments_fts, 0, '\x02', '\x03', '…', 20) AS s_tr
                         FROM segments_fts
                         JOIN segments s ON s.id = segments_fts.rowid
                         JOIN meetings m ON m.id = s.meeting_id
                         WHERE segments_fts MATCH ?1 AND s.hidden = 0 AND m.trashed_at IS NULL
                         ORDER BY bm25(segments_fts), m.started_at DESC
                         LIMIT ?2",
                    )?;
                    if let Ok(rows) = seg_stmt.query_map(params![fts, (limit * 6) as i64], |r| {
                        Ok((
                            r.get::<_, String>(0)?,
                            r.get::<_, String>(1)?,
                            r.get::<_, i64>(2)?,
                            r.get::<_, String>(3)?,
                            r.get::<_, String>(4)?,
                        ))
                    }) {
                        for row in rows.flatten() {
                            let (id, title, started_at, att_raw, raw_snip) = row;
                            if seen.contains(&id) { continue; }
                            if let Some(allow) = &allowed_ids { if !allow.contains(&id) { continue; } }
                            seen.insert(id.clone());
                            let attendees = resolve_attendees(&att_raw, &people_map);
                            hits.push(SearchHit {
                                meeting_id: id,
                                title,
                                started_at,
                                attendees,
                                folder: None,
                                source: "transcript".into(),
                                parts: parse_fts_snippet(&raw_snip),
                            });
                            if hits.len() >= limit { break; }
                        }
                    }
                }
            }
        }

        // 4. LIKE fallback — only when FTS5 cannot cover the query (CJK, special chars, or zero FTS hits),
        // avoiding costly full-table scans across hundreds of thousands of transcript lines on every keystroke.
        let needs_like = fts_opt.is_none()
            || hits.is_empty()
            || !query.chars().all(|c| c.is_ascii_alphanumeric() || c.is_ascii_whitespace() || c == '-' || c == '_');
        if needs_like && hits.len() < limit {
            let mut stmt = self.db.prepare_cached(
                "SELECT m.id, m.title, m.started_at, m.attendees, coalesce(n.enhanced, ''), coalesce(n.mine, '')
                 FROM meetings m
                 LEFT JOIN notes n ON n.meeting_id = m.id
                 WHERE m.trashed_at IS NULL
                   AND (lower(coalesce(n.enhanced, '')) LIKE ?1 OR lower(coalesce(n.mine, '')) LIKE ?1)
                 ORDER BY m.started_at DESC
                 LIMIT ?2",
            )?;
            if let Ok(rows) = stmt.query_map(params![like_pat, limit as i64], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, i64>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, String>(4)?,
                    r.get::<_, String>(5)?,
                ))
            }) {
                for row in rows.flatten() {
                    let (id, title, started_at, att_raw, enh, mine) = row;
                    if seen.contains(&id) { continue; }
                    if let Some(allow) = &allowed_ids { if !allow.contains(&id) { continue; } }
                    let (source, text) = if enh.to_lowercase().contains(&query_lower) {
                        ("summary", plain_markdown(&enh))
                    } else {
                        ("notes", plain_markdown(&mine))
                    };
                    seen.insert(id.clone());
                    let attendees = resolve_attendees(&att_raw, &people_map);
                    hits.push(SearchHit {
                        meeting_id: id,
                        title,
                        started_at,
                        attendees,
                        folder: None,
                        source: source.into(),
                        parts: excerpt_around(&text, query),
                    });
                    if hits.len() >= limit { break; }
                }
            }
        }
        if needs_like && hits.len() < limit {
            let mut stmt = self.db.prepare_cached(
                "SELECT m.id, m.title, m.started_at, m.attendees, s.text
                 FROM segments s
                 JOIN meetings m ON m.id = s.meeting_id
                 WHERE m.trashed_at IS NULL AND s.hidden = 0 AND lower(s.text) LIKE ?1
                 ORDER BY m.started_at DESC, s.start_ms ASC
                 LIMIT ?2",
            )?;
            if let Ok(rows) = stmt.query_map(params![like_pat, (limit * 4) as i64], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, i64>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, String>(4)?,
                ))
            }) {
                for row in rows.flatten() {
                    let (id, title, started_at, att_raw, text) = row;
                    if seen.contains(&id) { continue; }
                    if let Some(allow) = &allowed_ids { if !allow.contains(&id) { continue; } }
                    seen.insert(id.clone());
                    let attendees = resolve_attendees(&att_raw, &people_map);
                    hits.push(SearchHit {
                        meeting_id: id,
                        title,
                        started_at,
                        attendees,
                        folder: None,
                        source: "transcript".into(),
                        parts: excerpt_around(&text, query),
                    });
                    if hits.len() >= limit { break; }
                }
            }
        }

        // Attach folder chips ONLY for the matched hits
        if !hits.is_empty() {
            let hit_ids: Vec<&str> = hits.iter().map(|h| h.meeting_id.as_str()).collect();
            let folder_links = self.load_folder_links_for(&hit_ids)?;
            for hit in &mut hits {
                hit.folder = pick_folder(&folder_links, &hit.meeting_id, folder_id);
            }
        }

        Ok(hits)
    }

    fn load_people_map(&self) -> rusqlite::Result<HashMap<String, String>> {
        let mut map = HashMap::new();
        let mut stmt = self.db.prepare_cached("SELECT email, display_name FROM people WHERE display_name IS NOT NULL AND display_name != ''")?;
        let rows = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?;
        for row in rows.flatten() {
            map.insert(row.0.to_lowercase(), row.1);
        }
        Ok(map)
    }

    fn load_folder_links_for(&self, meeting_ids: &[&str]) -> rusqlite::Result<HashMap<String, Vec<FolderChip>>> {
        let mut map: HashMap<String, Vec<FolderChip>> = HashMap::new();
        if meeting_ids.is_empty() {
            return Ok(map);
        }
        let placeholders = vec!["?"; meeting_ids.len()].join(", ");
        let sql = format!(
            "SELECT fm.meeting_id, f.id, f.name, f.icon, f.color
             FROM folder_meetings fm
             JOIN folders f ON f.id = fm.folder_id
             WHERE fm.meeting_id IN ({placeholders})
             ORDER BY f.name COLLATE NOCASE ASC"
        );
        let mut stmt = self.db.prepare(&sql)?;
        let rows = stmt.query_map(rusqlite::params_from_iter(meeting_ids.iter().copied()), |r| {
            Ok((
                r.get::<_, String>(0)?,
                FolderChip {
                    id: r.get(1)?,
                    name: r.get(2)?,
                    icon: r.get::<_, Option<String>>(3)?.unwrap_or_else(|| "folder".into()),
                    color: r.get::<_, Option<String>>(4)?.unwrap_or_else(|| "default".into()),
                },
            ))
        })?;
        for row in rows.flatten() {
            map.entry(row.0).or_default().push(row.1);
        }
        Ok(map)
    }
}

pub fn init_schema(db: &Connection) -> rusqlite::Result<()> {
    // Low-RAM, fast-HDD SQLite pragmas (100% WAL-safe, 4 MiB cache cap, zero giant mmap RSS)
    db.execute_batch(
        "PRAGMA journal_mode = WAL;
         PRAGMA synchronous = NORMAL;
         PRAGMA foreign_keys = ON;
         PRAGMA busy_timeout = 5000;
         PRAGMA temp_store = MEMORY;
         PRAGMA cache_size = -4000;
         PRAGMA mmap_size = 0;",
    )?;

    // Fast read-only check: if the DB is already initialized at v2 with our tables, covering indexes,
    // and trigger definitions, skip all DDL and DROP/CREATE TRIGGER write transactions on startup!
    let user_version: i64 = db.query_row("PRAGMA user_version", [], |r| r.get(0)).unwrap_or(0);
    if user_version >= 2 && schema_already_current(db) {
        return Ok(());
    }

    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS own_emails (email TEXT PRIMARY KEY);
         CREATE TABLE IF NOT EXISTS meetings (
           id TEXT PRIMARY KEY, title TEXT NOT NULL, started_at INTEGER NOT NULL, ended_at INTEGER,
           event_id TEXT, app TEXT, attendees TEXT NOT NULL DEFAULT '[]', state TEXT NOT NULL, language TEXT
         );
         CREATE INDEX IF NOT EXISTS meetings_started ON meetings(started_at);
         CREATE INDEX IF NOT EXISTS meetings_event ON meetings(event_id);
         CREATE TABLE IF NOT EXISTS segments (
           id INTEGER PRIMARY KEY AUTOINCREMENT,
           meeting_id TEXT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
           track TEXT NOT NULL, start_ms INTEGER NOT NULL, end_ms INTEGER NOT NULL,
           text TEXT NOT NULL, speaker TEXT
         );
         CREATE INDEX IF NOT EXISTS segments_meeting ON segments(meeting_id, start_ms);
         CREATE TABLE IF NOT EXISTS notes (
           id INTEGER PRIMARY KEY AUTOINCREMENT,
           meeting_id TEXT NOT NULL UNIQUE REFERENCES meetings(id) ON DELETE CASCADE,
           mine TEXT NOT NULL DEFAULT '', enhanced TEXT, edited INTEGER NOT NULL DEFAULT 0
         );
         CREATE VIRTUAL TABLE IF NOT EXISTS segments_fts USING fts5(text, content='segments', content_rowid='id');
         CREATE TRIGGER IF NOT EXISTS segments_ai AFTER INSERT ON segments BEGIN
           INSERT INTO segments_fts(rowid, text) VALUES (new.id, new.text); END;
         CREATE VIRTUAL TABLE IF NOT EXISTS notes_fts USING fts5(mine, enhanced, content='notes', content_rowid='id');
         CREATE TRIGGER IF NOT EXISTS notes_ai AFTER INSERT ON notes BEGIN
           INSERT INTO notes_fts(rowid, mine, enhanced) VALUES (new.id, new.mine, new.enhanced); END;
         CREATE TRIGGER IF NOT EXISTS notes_ad AFTER DELETE ON notes BEGIN
           INSERT INTO notes_fts(notes_fts, rowid, mine, enhanced) VALUES ('delete', old.id, old.mine, old.enhanced); END;
         CREATE TRIGGER IF NOT EXISTS notes_au AFTER UPDATE ON notes BEGIN
           INSERT INTO notes_fts(notes_fts, rowid, mine, enhanced) VALUES ('delete', old.id, old.mine, old.enhanced);
           INSERT INTO notes_fts(rowid, mine, enhanced) VALUES (new.id, new.mine, new.enhanced); END;
         CREATE TABLE IF NOT EXISTS chat_turns (
           id INTEGER PRIMARY KEY AUTOINCREMENT,
           meeting_id TEXT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
           question TEXT NOT NULL, answer TEXT NOT NULL DEFAULT '', stopped INTEGER NOT NULL DEFAULT 0
         );
         CREATE INDEX IF NOT EXISTS chat_turns_meeting ON chat_turns(meeting_id, id);
         CREATE TABLE IF NOT EXISTS folders (id TEXT PRIMARY KEY, name TEXT NOT NULL, created_at INTEGER NOT NULL);
         CREATE TABLE IF NOT EXISTS folder_meetings (
           folder_id TEXT NOT NULL REFERENCES folders(id) ON DELETE CASCADE,
           meeting_id TEXT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
           added_at INTEGER NOT NULL, PRIMARY KEY (folder_id, meeting_id)
         );
         CREATE INDEX IF NOT EXISTS folder_meetings_meeting ON folder_meetings(meeting_id);
         CREATE TABLE IF NOT EXISTS recording_speakers (meeting_id TEXT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE, samples TEXT NOT NULL);
         CREATE TABLE IF NOT EXISTS transcription_drafts (meeting_id TEXT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE, payload TEXT NOT NULL);
         CREATE TABLE IF NOT EXISTS people (email TEXT PRIMARY KEY, display_name TEXT, seen_names TEXT NOT NULL DEFAULT '[]', first_seen INTEGER NOT NULL, last_seen INTEGER NOT NULL);
         CREATE TABLE IF NOT EXISTS library_sources (meeting_id TEXT PRIMARY KEY REFERENCES meetings(id) ON DELETE CASCADE, signature TEXT NOT NULL, people TEXT NOT NULL DEFAULT '[]');
         CREATE TABLE IF NOT EXISTS library_chunks (
           id INTEGER PRIMARY KEY AUTOINCREMENT,
           meeting_id TEXT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
           start_ms INTEGER NOT NULL, end_ms INTEGER NOT NULL, text TEXT NOT NULL,
           speakers TEXT NOT NULL DEFAULT '[]', vector BLOB, vector_model TEXT
         );
         CREATE INDEX IF NOT EXISTS library_chunks_meeting ON library_chunks(meeting_id, start_ms);
         CREATE TABLE IF NOT EXISTS conversations (
           id TEXT PRIMARY KEY, title TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
         );
         CREATE TABLE IF NOT EXISTS conversation_turns (
           id INTEGER PRIMARY KEY AUTOINCREMENT,
           conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
           question TEXT NOT NULL, answer TEXT NOT NULL DEFAULT '', stopped INTEGER NOT NULL DEFAULT 0,
           sources TEXT NOT NULL DEFAULT '[]', asked_at INTEGER NOT NULL
         );
         CREATE INDEX IF NOT EXISTS conversation_turns_conversation ON conversation_turns(conversation_id, id);",
    )?;

    ensure_columns(db, "folders", &[
        ("icon", "TEXT NOT NULL DEFAULT 'folder'"),
        ("color", "TEXT NOT NULL DEFAULT 'default'"),
        ("position", "INTEGER"),
    ])?;
    ensure_columns(db, "notes", &[
        ("edited", "INTEGER NOT NULL DEFAULT 0"),
        ("written_with", "TEXT"),
    ])?;
    ensure_columns(db, "meetings", &[
        ("dismissed_attendees", "TEXT"),
        ("suggested_folder_id", "TEXT"),
        ("suggestion_state", "TEXT"),
        ("suggestion_confidence", "REAL"),
        ("suggestion_attempt", "TEXT"),
        ("prepared_event_end", "INTEGER"),
        ("last_opened_at", "INTEGER"),
        ("speaker_order", "TEXT NOT NULL DEFAULT '[]'"),
        ("source", "TEXT"),
        ("source_id", "TEXT"),
        ("event_ended_at", "INTEGER"),
        ("event_title", "TEXT"),
        ("event_calendar_name", "TEXT"),
        ("event_calendar_source", "TEXT"),
        ("own_email", "TEXT"),
        ("event_started_at", "INTEGER"),
        ("transcription_state", "TEXT"),
        ("transcription_was_pending", "INTEGER NOT NULL DEFAULT 0"),
        ("transcription_again", "INTEGER NOT NULL DEFAULT 0"),
        ("summary_manual", "INTEGER NOT NULL DEFAULT 0"),
        ("transcription_deferred", "INTEGER NOT NULL DEFAULT 0"),
        ("transcription_pending", "INTEGER NOT NULL DEFAULT 0"),
        ("duration_ms", "INTEGER"),
        ("language", "TEXT"),
        ("trashed_at", "INTEGER"),
        ("keep_attendees", "INTEGER NOT NULL DEFAULT 1"),
        ("title_source", "TEXT NOT NULL DEFAULT 'user'"),
    ])?;
    ensure_columns(db, "segments", &[
        ("hidden", "INTEGER NOT NULL DEFAULT 0"),
        ("echo_confident", "INTEGER NOT NULL DEFAULT 0"),
    ])?;
    ensure_columns(db, "chat_turns", &[
        ("stopped", "INTEGER NOT NULL DEFAULT 0"),
        ("unified", "INTEGER NOT NULL DEFAULT 0"),
    ])?;
    ensure_columns(db, "conversations", &[
        ("chips", "TEXT NOT NULL DEFAULT '[]'"),
        ("draft", "TEXT NOT NULL DEFAULT ''"),
        ("draft_chips", "TEXT NOT NULL DEFAULT '[]'"),
        ("current_key", "TEXT"),
        ("legacy_meeting_id", "TEXT"),
        ("first_chips", "TEXT"),
    ])?;
    ensure_columns(db, "conversation_turns", &[
        ("waiting_model", "INTEGER NOT NULL DEFAULT 0"),
        ("scope", "TEXT"),
    ])?;

    // Covering partial indexes for instant meeting list pagination and has_transcript checks
    db.execute_batch(
        "CREATE INDEX IF NOT EXISTS meetings_active_started ON meetings(started_at DESC, id DESC) WHERE trashed_at IS NULL;
         CREATE INDEX IF NOT EXISTS segments_meeting_visible ON segments(meeting_id, start_ms, id) WHERE hidden = 0;",
    )?;

    if !triggers_up_to_date(db) {
        db.execute_batch(
            "DROP TRIGGER IF EXISTS segments_au;
             DROP TRIGGER IF EXISTS segments_ad;
             CREATE TRIGGER segments_ad AFTER DELETE ON segments WHEN old.hidden = 0 BEGIN
               INSERT INTO segments_fts(segments_fts, rowid, text) VALUES ('delete', old.id, old.text); END;
             CREATE TRIGGER segments_au AFTER UPDATE OF text, speaker ON segments WHEN new.hidden = 0 BEGIN
               INSERT INTO segments_fts(segments_fts, rowid, text) VALUES ('delete', old.id, old.text);
               INSERT INTO segments_fts(rowid, text) VALUES (new.id, new.text); END;",
        )?;
    }

    if user_version < 2 {
        let _ = db.execute_batch("PRAGMA user_version = 2;");
    }
    Ok(())
}

fn triggers_up_to_date(db: &Connection) -> bool {
    let ad: Option<String> = db
        .query_row("SELECT sql FROM sqlite_master WHERE type='trigger' AND name='segments_ad'", [], |r| r.get(0))
        .optional()
        .ok()
        .flatten();
    let au: Option<String> = db
        .query_row("SELECT sql FROM sqlite_master WHERE type='trigger' AND name='segments_au'", [], |r| r.get(0))
        .optional()
        .ok()
        .flatten();
    ad.as_deref().map(|s| s.contains("old.hidden = 0")).unwrap_or(false)
        && au.as_deref().map(|s| s.contains("UPDATE OF text, speaker") && s.contains("new.hidden = 0")).unwrap_or(false)
}

fn schema_already_current(db: &Connection) -> bool {
    let tables_ok: i64 = db
        .query_row(
            "SELECT count(*) FROM sqlite_master WHERE type = 'table' AND name IN (
                'meetings','segments','notes','segments_fts','notes_fts',
                'folders','folder_meetings','people','conversations','conversation_turns'
             )",
            [],
            |r| r.get(0),
        )
        .unwrap_or(0);
    if tables_ok < 10 {
        return false;
    }
    let idxs_ok: i64 = db
        .query_row(
            "SELECT count(*) FROM sqlite_master WHERE type = 'index' AND name IN (
                'meetings_active_started','segments_meeting_visible'
             )",
            [],
            |r| r.get(0),
        )
        .unwrap_or(0);
    if idxs_ok < 2 {
        return false;
    }
    let has_pos: i64 = db
        .query_row("SELECT count(*) FROM pragma_table_info('folders') WHERE name IN ('icon','color','position')", [], |r| r.get(0))
        .unwrap_or(0);
    let has_mt: i64 = db
        .query_row("SELECT count(*) FROM pragma_table_info('meetings') WHERE name IN ('trashed_at','title_source','speaker_order','duration_ms')", [], |r| r.get(0))
        .unwrap_or(0);
    let has_seg: i64 = db
        .query_row("SELECT count(*) FROM pragma_table_info('segments') WHERE name IN ('hidden','echo_confident')", [], |r| r.get(0))
        .unwrap_or(0);
    has_pos == 3 && has_mt == 4 && has_seg == 2 && triggers_up_to_date(db)
}

fn ensure_columns(db: &Connection, table: &str, cols: &[(&str, &str)]) -> rusqlite::Result<()> {
    let mut stmt = db.prepare(&format!("PRAGMA table_info(\"{table}\")"))?;
    let existing: HashSet<String> = stmt
        .query_map([], |r| r.get::<_, String>(1))?
        .collect::<rusqlite::Result<_>>()?;
    for (name, def) in cols {
        if !existing.contains(*name) {
            db.execute(&format!("ALTER TABLE \"{table}\" ADD COLUMN \"{name}\" {def}"), [])?;
        }
    }
    Ok(())
}

fn clean_folder_name(name: &str) -> String {
    clean_short(name, 200)
}

fn clean_short(text: &str, max: usize) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(max).collect()
}

fn normalize_email(raw: &str) -> Option<String> {
    let trimmed = raw.trim().to_lowercase();
    if trimmed.is_empty() || trimmed.len() > 200 || trimmed.contains(char::is_whitespace) || trimmed.contains('<') || trimmed.contains('>') {
        return None;
    }
    let (local, domain) = trimmed.split_once('@')?;
    if local.is_empty() || !domain.contains('.') || domain.starts_with('.') || domain.ends_with('.') || domain.contains('@') {
        return None;
    }
    Some(trimmed)
}

fn person_key(p: &Person) -> String {
    if let Some(em) = p.email.as_deref().and_then(normalize_email) {
        format!("email:{em}")
    } else {
        let name = clean_short(&p.name, 200).to_lowercase();
        if name.is_empty() { String::new() } else { format!("name:{name}") }
    }
}

fn resolve_attendees(raw: &str, people_map: &HashMap<String, String>) -> Vec<Person> {
    let parsed: Vec<Person> = serde_json::from_str(raw).unwrap_or_default();
    parsed
        .into_iter()
        .map(|mut p| {
            if let Some(email) = p.email.as_deref() {
                if let Some(display) = people_map.get(&email.trim().to_lowercase()) {
                    p.name = display.clone();
                }
            }
            p
        })
        .collect()
}

fn pick_folder(links: &HashMap<String, Vec<FolderChip>>, meeting_id: &str, preferred: Option<&str>) -> Option<FolderChip> {
    let list = links.get(meeting_id)?;
    if let Some(fid) = preferred {
        if let Some(f) = list.iter().find(|f| f.id == fid) {
            return Some(f.clone());
        }
    }
    list.first().cloned()
}

fn strip_md_line(line: &str) -> String {
    let mut s = line.replace("<mine>", "").replace("</mine>", "");
    let trimmed = s.trim_start();
    if let Some(rest) = trimmed.strip_prefix('#') {
        s = rest.trim_start_matches('#').trim_start().to_string();
    } else if let Some(rest) = trimmed.strip_prefix("- ").or_else(|| trimmed.strip_prefix("* ")).or_else(|| trimmed.strip_prefix("+ ")) {
        s = rest.to_string();
    } else if let Some(pos) = trimmed.find(". ") {
        if pos <= 3 && trimmed[..pos].chars().all(|c| c.is_ascii_digit()) {
            s = trimmed[pos + 2..].to_string();
        }
    }
    s = s.replace("**", "").replace("__", "");
    s
}

fn is_heading(line: &str) -> bool {
    let t = line.trim_start();
    t.starts_with('#') && t.trim_start_matches('#').starts_with(' ')
}

pub fn plain_markdown(md: &str) -> String {
    let parts: Vec<String> = md
        .lines()
        .map(|l| {
            let clean = strip_md_line(l);
            if is_heading(l) && !clean.trim().is_empty() {
                format!("{} ·", clean.trim())
            } else {
                clean
            }
        })
        .collect();
    let joined = parts.join(" ").split_whitespace().collect::<Vec<_>>().join(" ");
    joined.trim_end_matches(" ·").trim().to_string()
}

fn preview_of(enhanced: Option<&str>, mine: &str) -> String {
    let md = enhanced.filter(|s| !s.trim().is_empty()).unwrap_or(mine);
    if md.trim().is_empty() {
        return String::new();
    }
    let body: Vec<&str> = md.lines().filter(|l| !is_heading(l)).collect();
    let body_str = body.join("\n");
    let text = plain_markdown(if body_str.trim().is_empty() { md } else { &body_str });
    if text.chars().count() <= 200 {
        return text;
    }
    let truncated: String = text.chars().take(200).collect();
    let cut = truncated.rfind(' ').unwrap_or(truncated.len());
    format!("{}…", &truncated[..cut])
}

fn build_fts_query(raw: &str) -> Option<String> {
    let tokens: Vec<String> = raw
        .split(|c: char| !c.is_alphanumeric())
        .filter(|t| !t.is_empty())
        .map(|t| format!("\"{}\"*", t.replace('"', "")))
        .collect();
    if tokens.is_empty() {
        None
    } else {
        Some(tokens.join(" "))
    }
}

fn parse_fts_snippet(raw: &str) -> Vec<SnippetPart> {
    let cleaned = plain_markdown(raw);
    let mut parts = Vec::new();
    for (i, chunk) in cleaned.split('\x02').enumerate() {
        if i == 0 {
            if !chunk.is_empty() {
                parts.push(SnippetPart { text: chunk.to_string(), hit: false });
            }
        } else if let Some((a, b)) = chunk.split_once('\x03') {
            if !a.is_empty() {
                parts.push(SnippetPart { text: a.to_string(), hit: true });
            }
            if !b.is_empty() {
                parts.push(SnippetPart { text: b.to_string(), hit: false });
            }
        } else if !chunk.is_empty() {
            parts.push(SnippetPart { text: chunk.to_string(), hit: true });
        }
    }
    parts
}

fn highlight_substring(text: &str, needle: &str) -> Vec<SnippetPart> {
    let lower_t = text.to_lowercase();
    let lower_n = needle.to_lowercase();
    if lower_n.is_empty() {
        return vec![SnippetPart { text: text.to_string(), hit: false }];
    }
    // Simple byte-safe split when ASCII/same char len; otherwise fall back safely
    if lower_t.len() != text.len() {
        return vec![SnippetPart { text: text.to_string(), hit: true }];
    }
    let mut out = Vec::new();
    let mut cursor = 0usize;
    while let Some(rel) = lower_t[cursor..].find(&lower_n) {
        let start = cursor + rel;
        let end = start + lower_n.len();
        if start > cursor {
            out.push(SnippetPart { text: text[cursor..start].to_string(), hit: false });
        }
        out.push(SnippetPart { text: text[start..end].to_string(), hit: true });
        cursor = end;
    }
    if cursor < text.len() {
        out.push(SnippetPart { text: text[cursor..].to_string(), hit: false });
    }
    out
}

fn excerpt_around(text: &str, needle: &str) -> Vec<SnippetPart> {
    let chars: Vec<char> = text.chars().collect();
    let lower = text.to_lowercase();
    let needle_lower = needle.to_lowercase();
    if let Some(byte_idx) = lower.find(&needle_lower) {
        let char_idx = lower[..byte_idx].chars().count();
        let from = char_idx.saturating_sub(40);
        let to = (char_idx + needle.chars().count() + 80).min(chars.len());
        let mut piece: String = chars[from..to].iter().collect();
        if from > 0 { piece = format!("…{piece}"); }
        if to < chars.len() { piece.push('…'); }
        highlight_substring(&piece, needle)
    } else {
        let piece: String = chars.into_iter().take(120).collect();
        vec![SnippetPart { text: piece, hit: false }]
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn crud_and_fts_search_work() {
        let tmp = std::env::temp_dir().join(format!("yogurt-store-test-{}", uuid::Uuid::new_v4()));
        let db_path = tmp.join("yogurt.db");
        let store = Store::open(&db_path).unwrap();

        let f = store.create_folder("Product", "rocket", "violet").unwrap();
        assert_eq!(f.icon, "rocket");
        store.db.execute(
            "INSERT INTO meetings (id, title, started_at, ended_at, attendees, state) VALUES ('m1', 'Q3 Roadmap Sync', 1700000000000, 1700001800000, '[{\"name\":\"Alice\",\"email\":\"alice@example.com\"}]', 'done')",
            [],
        ).unwrap();
        store.save_notes("m1", "enhanced", "## Key Decisions\n- Ship Yogurt Reader for low-spec laptops\n- Keep RAM tiny").unwrap();
        store.db.execute(
            "INSERT INTO segments (meeting_id, track, start_ms, end_ms, text, speaker, hidden) VALUES ('m1', 'them', 1000, 3000, 'Performance on Celeron laptops is critical.', 'Alice', 0)",
            [],
        ).unwrap();
        store.set_meeting_folder("m1", &f.id, true).unwrap();

        let cards = store.list_meetings(&tmp, None, None, None, 20, false).unwrap();
        assert_eq!(cards.len(), 1);
        assert_eq!(cards[0].title, "Q3 Roadmap Sync");
        assert!(cards[0].has_summary);
        assert!(cards[0].has_transcript);
        assert_eq!(cards[0].folders.len(), 1);

        let hits_notes = store.search("low-spec", None, 20).unwrap();
        assert_eq!(hits_notes.len(), 1);
        assert_eq!(hits_notes[0].source, "summary");
        assert!(hits_notes[0].parts.iter().any(|p| p.hit));

        let hits_tr = store.search("Celeron", None, 20).unwrap();
        assert_eq!(hits_tr.len(), 1);
        assert_eq!(hits_tr[0].source, "transcript");
        assert!(hits_tr[0].parts.iter().any(|p| p.hit && p.text.eq_ignore_ascii_case("Celeron")));

        // Attendee add / rename / remove
        assert!(store.add_attendee("m1", "CTO Bob", Some("bob@acme.com"), None).unwrap());
        assert!(store.rename_attendee("m1", 1, "Bob (CTO)", Some("bob@acme.com")).unwrap());
        let detail = store.get_meeting_detail(&tmp, "m1").unwrap().unwrap();
        assert_eq!(detail.attendees.len(), 2);
        assert_eq!(detail.attendees[1].name, "Bob (CTO)");
        let removed = store.remove_attendee("m1", 1).unwrap().unwrap();
        assert_eq!(removed.name, "Bob (CTO)");
        assert_eq!(store.get_meeting_detail(&tmp, "m1").unwrap().unwrap().attendees.len(), 1);

        // Inline transcript edit, speaker rename, delete & restore
        let seg_id = detail.segments[0].id;
        assert!(store.update_segment_text("m1", seg_id, "Performance on budget laptops is vital.").unwrap());
        assert_eq!(store.search("vital", None, 20).unwrap().len(), 1);
        assert_eq!(store.rename_speaker("m1", "them", Some("Alice"), Some("Director Alice"), None).unwrap(), 1);
        let d2 = store.get_meeting_detail(&tmp, "m1").unwrap().unwrap();
        assert_eq!(d2.segments[0].speaker.as_deref(), Some("Director Alice"));
        let deleted_seg = store.delete_segment("m1", seg_id).unwrap().unwrap();
        assert_eq!(store.get_meeting_detail(&tmp, "m1").unwrap().unwrap().segments.len(), 0);
        let restored = store.restore_segment("m1", &deleted_seg.track, deleted_seg.start_ms, deleted_seg.end_ms, &deleted_seg.text, deleted_seg.speaker.as_deref(), deleted_seg.hidden).unwrap();
        assert_eq!(restored.text, "Performance on budget laptops is vital.");

        // Folder reorder & new note
        let f2 = store.create_folder("Board", "briefcase", "rose").unwrap();
        assert!(store.reorder_folders(&[f2.id.clone(), f.id.clone()]).unwrap());
        let folders = store.list_folders().unwrap();
        assert_eq!(folders[0].id, f2.id);
        let new_id = store.create_meeting(Some("Standup"), Some(&f2.id)).unwrap();
        assert!(store.get_meeting_detail(&tmp, &new_id).unwrap().is_some());

        store.trash_meeting("m1").unwrap();
        assert_eq!(store.list_meetings(&tmp, None, None, None, 20, false).unwrap().len(), 1);
        assert_eq!(store.list_meetings(&tmp, None, None, None, 20, true).unwrap().len(), 1);

        store.restore_meeting("m1").unwrap();
        assert_eq!(store.list_meetings(&tmp, None, None, None, 20, false).unwrap().len(), 2);

        drop(store);
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn readonly_wal_and_large_library_queries_are_fast_and_accurate() {
        let tmp = std::env::temp_dir().join(format!("yogurt-perf-test-{}", uuid::Uuid::new_v4()));
        let db_path = tmp.join("yogurt.db");
        let store = Store::open(&db_path).unwrap();

        // Populate 200 meetings + 1 meeting with 2,000 transcript segments inside a single transaction
        store.db.execute_batch("BEGIN").unwrap();
        let f = store.create_folder("Engineering", "code", "blue").unwrap();
        for i in 0..200i64 {
            let id = format!("m-{i:04}");
            store.db.execute(
                "INSERT INTO meetings (id, title, started_at, ended_at, attendees, state) VALUES (?1, ?2, ?3, ?4, '[]', 'done')",
                params![id, format!("Weekly Sync #{i}"), 1700000000000i64 + i * 60_000, 1700001800000i64 + i * 60_000],
            ).unwrap();
            store.db.execute(
                "INSERT INTO notes (meeting_id, mine, enhanced, edited) VALUES (?1, ?2, ?3, 0)",
                params![id, format!("Note {i}"), format!("## Summary\nMeeting {i} discussed budget and roadmap.")],
            ).unwrap();
            if i % 4 == 0 {
                store.db.execute(
                    "INSERT OR IGNORE INTO folder_meetings (folder_id, meeting_id, added_at) VALUES (?1, ?2, 1)",
                    params![f.id, id],
                ).unwrap();
            }
        }
        for s in 0..2000i64 {
            let text = if s == 1337 {
                "Special sentinel xylophone benchmark line for FTS5 speed check."
            } else {
                "Regular discussion segment about quarterly goals and tasks."
            };
            store.db.execute(
                "INSERT INTO segments (meeting_id, track, start_ms, end_ms, text, speaker, hidden) VALUES ('m-0199', 'them', ?1, ?2, ?3, 'Alex', 0)",
                params![s * 2000, s * 2000 + 1800, text],
            ).unwrap();
        }
        store.db.execute_batch("COMMIT").unwrap();

        // Re-open exercises fast-path schema_already_current() + read-only WAL connection
        drop(store);
        let store2 = Store::open(&db_path).unwrap();
        let ro = Store::open_readonly(&db_path).unwrap();
        assert!(schema_already_current(&store2.db));

        let cards = ro.list_meetings(&tmp, None, None, None, 50, false).unwrap();
        assert_eq!(cards.len(), 50);
        assert!(cards[0].has_transcript);
        assert_eq!(ro.get_meeting_folders("m-0196").unwrap().len(), 1);

        let detail = ro.get_meeting_detail(&tmp, "m-0199").unwrap().unwrap();
        assert_eq!(detail.segments.len(), 2000);

        let hits = ro.search("xylophone", None, 20).unwrap();
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].meeting_id, "m-0199");
        assert_eq!(hits[0].source, "transcript");

        // Mid-word substring fallback still works when FTS5 has zero hits
        let sub_hits = ro.search("ylophon", None, 20).unwrap();
        assert_eq!(sub_hits.len(), 1);
        assert_eq!(sub_hits[0].meeting_id, "m-0199");

        drop(ro);
        drop(store2);
        let _ = std::fs::remove_dir_all(&tmp);
    }
}
