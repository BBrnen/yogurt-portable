use crate::audio;
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

pub const FOLDER_COLORS: &[&str] = &[
    "default", "violet", "blue", "teal", "green", "amber", "orange", "rose",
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
    pub attendees: Vec<Person>,
    pub state: String,
    pub trashed_at: Option<i64>,
    pub folders: Vec<FolderChip>,
    pub notes: NotesData,
    pub segments: Vec<SegmentView>,
    pub hidden_count: usize,
    pub tracks: Vec<String>,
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

    pub fn list_folders(&self) -> rusqlite::Result<Vec<Folder>> {
        let mut stmt = self.db.prepare(
            "SELECT sp.id, sp.name, sp.icon, sp.color, sp.created_at,
                (SELECT count(*) FROM folder_meetings x
                 WHERE x.folder_id = sp.id
                   AND x.meeting_id NOT IN (SELECT id FROM meetings WHERE trashed_at IS NOT NULL)) AS cnt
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

    pub fn create_folder(&self, raw_name: &str, color: &str) -> rusqlite::Result<Folder> {
        let name = clean_folder_name(raw_name);
        if name.is_empty() {
            return Err(rusqlite::Error::InvalidParameterName("Folder name cannot be empty".into()));
        }
        let color = if FOLDER_COLORS.contains(&color) { color } else { "default" };
        let id = uuid::Uuid::new_v4().to_string();
        let created_at = now_ms();
        self.db.execute(
            "INSERT INTO folders (id, name, created_at, icon, color) VALUES (?1, ?2, ?3, 'folder', ?4)",
            params![id, name, created_at, color],
        )?;
        Ok(Folder {
            id,
            name,
            icon: "folder".into(),
            color: color.into(),
            created_at,
            count: 0,
        })
    }

    pub fn update_folder(&self, id: &str, name: Option<&str>, color: Option<&str>) -> rusqlite::Result<bool> {
        let mut changed = false;
        if let Some(raw) = name {
            let clean = clean_folder_name(raw);
            if !clean.is_empty() {
                changed |= self.db.execute("UPDATE folders SET name = ?1 WHERE id = ?2", params![clean, id])? > 0;
            }
        }
        if let Some(c) = color {
            if FOLDER_COLORS.contains(&c) {
                changed |= self.db.execute("UPDATE folders SET color = ?1 WHERE id = ?2", params![c, id])? > 0;
            }
        }
        Ok(changed)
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
        let people_map = self.load_people_map()?;
        let folder_links = self.load_folder_links()?;

        let mut sql = String::from(
            "SELECT m.id, m.title, m.started_at, m.ended_at, m.duration_ms, m.app, m.attendees, m.state, m.trashed_at,
                    coalesce(n.mine, ''), n.enhanced,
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

        let mut stmt = self.db.prepare(&sql)?;
        let rows = stmt.query_map(rusqlite::params_from_iter(params_vec), |r| {
            let id: String = r.get(0)?;
            let title: String = r.get(1)?;
            let started_at: i64 = r.get(2)?;
            let ended_at: Option<i64> = r.get(3)?;
            let duration_ms: Option<i64> = r.get(4)?;
            let app: Option<String> = r.get(5)?;
            let attendees_raw: String = r.get(6)?;
            let state: String = r.get(7)?;
            let trashed_at: Option<i64> = r.get(8)?;
            let mine: String = r.get(9)?;
            let enhanced: Option<String> = r.get(10)?;
            let has_tr: i64 = r.get(11)?;
            Ok((id, title, started_at, ended_at, duration_ms, app, attendees_raw, state, trashed_at, mine, enhanced, has_tr != 0))
        })?;

        let mut out = Vec::new();
        for item in rows {
            let (id, title, started_at, ended_at, duration_ms, app, attendees_raw, state, trashed_at, mine, enhanced, has_transcript) = item?;
            let attendees = resolve_attendees(&attendees_raw, &people_map);
            let has_summary = enhanced.as_deref().map(|s| !s.trim().is_empty()).unwrap_or(false);
            let preview = preview_of(enhanced.as_deref(), &mine);
            let folders = folder_links.get(&id).cloned().unwrap_or_default();
            let has_audio = audio::has_any_audio(meetings_dir, &id);
            out.push(MeetingCard {
                id,
                title,
                started_at,
                ended_at,
                duration_ms,
                app,
                attendees,
                state,
                trashed_at,
                preview,
                folders,
                has_audio,
                has_summary,
                has_transcript,
            });
        }
        Ok(out)
    }

    pub fn get_meeting_detail(&self, meetings_dir: &Path, id: &str) -> rusqlite::Result<Option<MeetingDetail>> {
        let row = self.db.query_row(
            "SELECT m.id, m.title, m.started_at, m.ended_at, m.duration_ms, m.app, m.language,
                    m.attendees, m.state, m.trashed_at, coalesce(m.speaker_order, '[]'),
                    coalesce(n.mine, ''), coalesce(n.enhanced, ''), coalesce(n.edited, 0)
             FROM meetings m
             LEFT JOIN notes n ON n.meeting_id = m.id
             WHERE m.id = ?1",
            params![id],
            |r| {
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
                    r.get::<_, String>(12)?,
                    r.get::<_, i64>(13)? != 0,
                ))
            },
        ).optional()?;

        let Some((id, title, started_at, ended_at, duration_ms, app, language, attendees_raw, state, trashed_at, speaker_order_raw, mine, enhanced, edited)) = row else {
            return Ok(None);
        };

        let _ = self.db.execute("UPDATE meetings SET last_opened_at = ?1 WHERE id = ?2", params![now_ms(), id]);

        let people_map = self.load_people_map()?;
        let attendees = resolve_attendees(&attendees_raw, &people_map);

        let mut folders_stmt = self.db.prepare(
            "SELECT f.id, f.name, f.icon, f.color
             FROM folders f
             JOIN folder_meetings fm ON fm.folder_id = f.id
             WHERE fm.meeting_id = ?1
             ORDER BY f.name COLLATE NOCASE ASC",
        )?;
        let folders: Vec<FolderChip> = folders_stmt
            .query_map(params![id], |r| {
                Ok(FolderChip {
                    id: r.get(0)?,
                    name: r.get(1)?,
                    icon: r.get::<_, Option<String>>(2)?.unwrap_or_else(|| "folder".into()),
                    color: r.get::<_, Option<String>>(3)?.unwrap_or_else(|| "default".into()),
                })
            })?
            .collect::<rusqlite::Result<_>>()?;

        let mut order: Vec<String> = serde_json::from_str(&speaker_order_raw).unwrap_or_default();

        let mut seg_stmt = self.db.prepare(
            "SELECT id, track, start_ms, end_ms, text, speaker, coalesce(hidden, 0)
             FROM segments
             WHERE meeting_id = ?1
             ORDER BY start_ms ASC, id ASC",
        )?;
        let raw_segments: Vec<(i64, String, i64, i64, String, Option<String>, bool)> = seg_stmt
            .query_map(params![id], |r| {
                Ok((
                    r.get(0)?,
                    r.get(1)?,
                    r.get(2)?,
                    r.get(3)?,
                    r.get(4)?,
                    r.get(5)?,
                    r.get::<_, i64>(6)? != 0,
                ))
            })?
            .collect::<rusqlite::Result<_>>()?;

        for (_, track, _, _, _, speaker, hidden) in &raw_segments {
            if !*hidden && track == "them" {
                if let Some(name) = speaker.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                    if !order.iter().any(|x| x == name) {
                        order.push(name.to_string());
                    }
                }
            }
        }

        let mut hidden_count = 0usize;
        let mut segments = Vec::with_capacity(raw_segments.len());
        for (seg_id, track, start_ms, end_ms, text, speaker, hidden) in raw_segments {
            if hidden {
                hidden_count += 1;
            }
            let speaker_color = if track == "them" {
                speaker
                    .as_deref()
                    .and_then(|s| order.iter().position(|x| x == s))
                    .map(|idx| idx % SPEAKER_COLOR_COUNT)
            } else {
                None
            };
            segments.push(SegmentView {
                id: seg_id,
                track,
                start_ms,
                end_ms,
                text,
                speaker,
                hidden,
                speaker_color,
            });
        }

        let tracks = audio::available_tracks(meetings_dir, &id);

        Ok(Some(MeetingDetail {
            id,
            title,
            started_at,
            ended_at,
            duration_ms,
            app,
            language,
            attendees,
            state,
            trashed_at,
            folders,
            notes: NotesData { mine, enhanced, edited },
            segments,
            hidden_count,
            tracks,
        }))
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
        let people_map = self.load_people_map()?;
        let folder_links = self.load_folder_links()?;

        if query.is_empty() {
            // Return recent 8 meetings when search opens empty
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

        let allowed_ids: Option<HashSet<String>> = if let Some(fid) = folder_id {
            let mut s = self.db.prepare("SELECT meeting_id FROM folder_meetings WHERE folder_id = ?1")?;
            let set: HashSet<String> = s.query_map(params![fid], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?;
            Some(set)
        } else {
            None
        };

        let mut seen = HashSet::new();
        let mut hits: Vec<SearchHit> = Vec::new();
        let like_pat = format!("%{}%", query.to_lowercase());
        let query_lower = query.to_lowercase();

        // 1. Title & attendee matches first (highest signal)
        {
            let mut stmt = self.db.prepare(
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
                let attendees = resolve_attendees(&att_raw, &people_map);
                let title_hit = title.to_lowercase().contains(&query_lower);
                let person_hit = attendees.iter().any(|p| {
                    p.name.to_lowercase().contains(&query_lower)
                        || p.email.as_deref().map(|e| e.to_lowercase().contains(&query_lower)).unwrap_or(false)
                });
                if title_hit || person_hit {
                    seen.insert(id.clone());
                    let folder = pick_folder(&folder_links, &id, folder_id);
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
                        folder,
                        source: "title".into(),
                        parts: snippet,
                    });
                    if hits.len() >= limit {
                        return Ok(hits);
                    }
                }
            }
        }

        // 2. FTS5 search on notes (Summary + My Notes)
        if let Some(fts) = build_fts_query(query) {
            let mut stmt = self.db.prepare(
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
                    let folder = pick_folder(&folder_links, &id, folder_id);
                    hits.push(SearchHit {
                        meeting_id: id,
                        title,
                        started_at,
                        attendees,
                        folder,
                        source: source.into(),
                        parts: parse_fts_snippet(&raw_snip),
                    });
                    if hits.len() >= limit { return Ok(hits); }
                }
            }

            // 3. FTS5 search on transcript segments (deduplicated per meeting in Rust)
            let mut seg_stmt = self.db.prepare(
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
                    let folder = pick_folder(&folder_links, &id, folder_id);
                    hits.push(SearchHit {
                        meeting_id: id,
                        title,
                        started_at,
                        attendees,
                        folder,
                        source: "transcript".into(),
                        parts: parse_fts_snippet(&raw_snip),
                    });
                    if hits.len() >= limit { return Ok(hits); }
                }
            }
        }

        // 4. LIKE fallback (handles CJK, partial substrings, special characters in notes & transcripts)
        if hits.len() < limit {
            let mut stmt = self.db.prepare(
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
                    let folder = pick_folder(&folder_links, &id, folder_id);
                    hits.push(SearchHit {
                        meeting_id: id,
                        title,
                        started_at,
                        attendees,
                        folder,
                        source: source.into(),
                        parts: excerpt_around(&text, query),
                    });
                    if hits.len() >= limit { return Ok(hits); }
                }
            }
        }
        if hits.len() < limit {
            let mut stmt = self.db.prepare(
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
                    let folder = pick_folder(&folder_links, &id, folder_id);
                    hits.push(SearchHit {
                        meeting_id: id,
                        title,
                        started_at,
                        attendees,
                        folder,
                        source: "transcript".into(),
                        parts: excerpt_around(&text, query),
                    });
                    if hits.len() >= limit { return Ok(hits); }
                }
            }
        }

        Ok(hits)
    }

    fn load_people_map(&self) -> rusqlite::Result<HashMap<String, String>> {
        let mut map = HashMap::new();
        let mut stmt = self.db.prepare("SELECT email, display_name FROM people WHERE display_name IS NOT NULL AND display_name != ''")?;
        let rows = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?;
        for row in rows.flatten() {
            map.insert(row.0.to_lowercase(), row.1);
        }
        Ok(map)
    }

    fn load_folder_links(&self) -> rusqlite::Result<HashMap<String, Vec<FolderChip>>> {
        let mut map: HashMap<String, Vec<FolderChip>> = HashMap::new();
        let mut stmt = self.db.prepare(
            "SELECT fm.meeting_id, f.id, f.name, f.icon, f.color
             FROM folder_meetings fm
             JOIN folders f ON f.id = fm.folder_id
             ORDER BY f.name COLLATE NOCASE ASC",
        )?;
        let rows = stmt.query_map([], |r| {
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
    db.execute_batch(
        "PRAGMA journal_mode = WAL;
         PRAGMA foreign_keys = ON;
         PRAGMA busy_timeout = 5000;
         CREATE TABLE IF NOT EXISTS own_emails (email TEXT PRIMARY KEY);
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

    db.execute_batch(
        "DROP TRIGGER IF EXISTS segments_au;
         DROP TRIGGER IF EXISTS segments_ad;
         CREATE TRIGGER segments_ad AFTER DELETE ON segments WHEN old.hidden = 0 BEGIN
           INSERT INTO segments_fts(segments_fts, rowid, text) VALUES ('delete', old.id, old.text); END;
         CREATE TRIGGER segments_au AFTER UPDATE OF text, speaker ON segments WHEN new.hidden = 0 BEGIN
           INSERT INTO segments_fts(segments_fts, rowid, text) VALUES ('delete', old.id, old.text);
           INSERT INTO segments_fts(rowid, text) VALUES (new.id, new.text); END;",
    )?;

    let user_version: i64 = db.query_row("PRAGMA user_version", [], |r| r.get(0)).unwrap_or(0);
    if user_version < 2 {
        let _ = db.execute_batch("PRAGMA user_version = 2;");
    }
    Ok(())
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
    name.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(200).collect()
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

        let f = store.create_folder("Product", "violet").unwrap();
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

        store.trash_meeting("m1").unwrap();
        assert_eq!(store.list_meetings(&tmp, None, None, None, 20, false).unwrap().len(), 0);
        assert_eq!(store.list_meetings(&tmp, None, None, None, 20, true).unwrap().len(), 1);

        store.restore_meeting("m1").unwrap();
        assert_eq!(store.list_meetings(&tmp, None, None, None, 20, false).unwrap().len(), 1);

        drop(store);
        let _ = std::fs::remove_dir_all(&tmp);
    }
}
