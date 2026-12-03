use crate::audio::is_safe_id;
use crate::store::now_ms;
use rusqlite::{Connection, OpenFlags, types::Value as SqlValue};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs::{self, File};
use std::io::Read;
use std::path::{Component, Path};
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

pub const BACKUP_FORMAT: i64 = 1;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Manifest {
    pub format: i64,
    pub app: String,
    pub created_at: i64,
    pub meetings: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub include_audio: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportResult {
    pub ok: bool,
    pub added: usize,
    pub updated: usize,
    pub skipped: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportResult {
    pub ok: bool,
    pub meetings: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

fn q(ident: &str) -> String {
    format!("\"{}\"", ident.replace('"', "\"\""))
}

fn table_names(db: &Connection) -> rusqlite::Result<HashSet<String>> {
    let mut stmt = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'")?;
    let rows = stmt.query_map([], |r| r.get::<_, String>(0))?;
    rows.collect()
}

struct ColInfo {
    name: String,
    col_type: String,
    pk: i64,
}

fn table_columns(db: &Connection, table: &str) -> rusqlite::Result<Vec<ColInfo>> {
    let mut stmt = db.prepare(&format!("PRAGMA table_info({})", q(table)))?;
    let rows = stmt.query_map([], |r| {
        Ok(ColInfo {
            name: r.get(1)?,
            col_type: r.get(2)?,
            pk: r.get(5)?,
        })
    })?;
    rows.collect()
}

fn meeting_child_tables(db: &Connection) -> rusqlite::Result<Vec<(String, String)>> {
    let mut out = Vec::new();
    for table in table_names(db)? {
        if table.starts_with("sqlite_") {
            continue;
        }
        let mut stmt = db.prepare(&format!("PRAGMA foreign_key_list({})", q(&table)))?;
        let fks: Vec<(String, String)> = stmt
            .query_map([], |r| Ok((r.get::<_, String>(2)?, r.get::<_, String>(3)?)))?
            .collect::<rusqlite::Result<_>>()?;
        if let Some((_, from_col)) = fks.into_iter().find(|(t, _)| t == "meetings") {
            out.push((table, from_col));
        }
    }
    out.sort();
    Ok(out)
}

fn common_cols(into: &Connection, from: &Connection, table: &str) -> rusqlite::Result<Vec<String>> {
    let mine = table_columns(into, table)?;
    let pks: Vec<&ColInfo> = mine.iter().filter(|c| c.pk > 0).collect();
    let auto_int_pk = if pks.len() == 1 && pks[0].col_type.eq_ignore_ascii_case("INTEGER") {
        Some(pks[0].name.as_str())
    } else {
        None
    };
    let theirs: HashSet<String> = table_columns(from, table)?.into_iter().map(|c| c.name).collect();
    Ok(mine
        .iter()
        .map(|c| c.name.clone())
        .filter(|n| theirs.contains(n) && Some(n.as_str()) != auto_int_pk)
        .collect())
}

fn read_rows(db: &Connection, table: &str, col: &str, cols: &[String], id: &str) -> rusqlite::Result<Vec<Vec<SqlValue>>> {
    if cols.is_empty() {
        return Ok(Vec::new());
    }
    let col_list = cols.iter().map(|c| q(c)).collect::<Vec<_>>().join(", ");
    let mut stmt = db.prepare(&format!("SELECT {col_list} FROM {} WHERE {} = ?1", q(table), q(col)))?;
    let rows = stmt.query_map([id], |r| {
        let mut row = Vec::with_capacity(cols.len());
        for i in 0..cols.len() {
            row.push(r.get::<_, SqlValue>(i)?);
        }
        Ok(row)
    })?;
    rows.collect()
}

fn normalize_row(table: &str, cols: &[String], row: &mut [SqlValue]) {
    if table == "meetings" {
        if let Some(idx) = cols.iter().position(|c| c == "state") {
            if matches!(&row[idx], SqlValue::Text(s) if s == "recording") {
                row[idx] = SqlValue::Text("stopped".into());
            }
        }
    }
}

fn insert_row(into: &Connection, table: &str, cols: &[String], row: &[SqlValue]) -> rusqlite::Result<()> {
    let col_list = cols.iter().map(|c| q(c)).collect::<Vec<_>>().join(", ");
    let placeholders = (0..cols.len()).map(|_| "?").collect::<Vec<_>>().join(", ");
    let sql = format!("INSERT INTO {} ({col_list}) VALUES ({placeholders})", q(table));
    into.execute(&sql, rusqlite::params_from_iter(row.iter()))?;

    // Match Yogurt's FTS rule: hidden echo segments stay out of segments_fts.
    if table == "segments" {
        let rowid = into.last_insert_rowid();
        let hidden_row: Option<(i64, String)> = into
            .query_row("SELECT coalesce(hidden, 0), text FROM segments WHERE rowid = ?1", [rowid], |r| {
                Ok((r.get(0)?, r.get(1)?))
            })
            .ok();
        if let Some((1, text)) = hidden_row {
            let _ = into.execute(
                "INSERT INTO segments_fts(segments_fts, rowid, text) VALUES ('delete', ?1, ?2)",
                rusqlite::params![rowid, text],
            );
        }
    }
    Ok(())
}

fn rows_equal(a: &[Vec<SqlValue>], b: &[Vec<SqlValue>], ignore_indices: &HashSet<usize>) -> bool {
    if a.len() != b.len() {
        return false;
    }
    for (ra, rb) in a.iter().zip(b.iter()) {
        if ra.len() != rb.len() {
            return false;
        }
        for (i, (va, vb)) in ra.iter().zip(rb.iter()).enumerate() {
            if ignore_indices.contains(&i) {
                continue;
            }
            if va != vb {
                return false;
            }
        }
    }
    true
}

fn split_ids(into: &Connection, from: &Connection, table: &str) -> rusqlite::Result<(Vec<String>, Vec<String>, usize)> {
    if !table_names(from)?.contains(table) || !table_names(into)?.contains(table) {
        return Ok((Vec::new(), Vec::new(), 0));
    }
    let mut stmt = from.prepare(&format!("SELECT id FROM {}", q(table)))?;
    let ids: Vec<String> = stmt
        .query_map([], |r| r.get::<_, String>(0))?
        .filter_map(|r| r.ok())
        .filter(|id| is_safe_id(id))
        .collect();

    let mut check_here = into.prepare(&format!("SELECT 1 FROM {} WHERE id = ?1", q(table)))?;
    let mut add = Vec::new();
    let mut existing = Vec::new();
    for id in &ids {
        if check_here.exists([id])? {
            existing.push(id.clone());
        } else {
            add.push(id.clone());
        }
    }
    let skipped = ids.len() - add.len();
    Ok((add, existing, skipped))
}

/// Safely unpacks a zip archive into `dest`, rejecting path traversal and symlinks.
fn unpack_safe(zip_path: &Path, dest: &Path) -> std::io::Result<()> {
    let file = File::open(zip_path)?;
    let mut archive = ZipArchive::new(file).map_err(|e| std::io::Error::new(std::io::ErrorKind::InvalidData, e))?;
    for i in 0..archive.len() {
        let mut entry = archive.by_index(i).map_err(|e| std::io::Error::new(std::io::ErrorKind::InvalidData, e))?;
        let Some(rel) = entry.enclosed_name() else {
            continue;
        };
        if rel.components().any(|c| matches!(c, Component::ParentDir | Component::RootDir | Component::Prefix(_))) {
            continue;
        }
        let target = dest.join(rel);
        if entry.is_dir() {
            fs::create_dir_all(&target)?;
        } else if entry.is_file() {
            if let Some(parent) = target.parent() {
                fs::create_dir_all(parent)?;
            }
            let mut out = File::create(&target)?;
            std::io::copy(&mut entry, &mut out)?;
        }
    }
    Ok(())
}

fn is_scratch(name: &str) -> bool {
    name.ends_with(".f32") || name.ends_with(".part")
}

/// Compares two files in 64 KiB streaming chunks so large audio files never load fully into RAM.
fn files_equal_streamed(a: &Path, b: &Path) -> std::io::Result<bool> {
    let mut fa = File::open(a)?;
    let mut fb = File::open(b)?;
    let mut ba = [0u8; 64 * 1024];
    let mut bb = [0u8; 64 * 1024];
    loop {
        let na = fa.read(&mut ba)?;
        let nb = fb.read(&mut bb)?;
        if na != nb {
            return Ok(false);
        }
        if na == 0 {
            return Ok(true);
        }
        if ba[..na] != bb[..nb] {
            return Ok(false);
        }
    }
}

fn copy_dir_plain(src: &Path, dest: &Path) -> std::io::Result<bool> {
    if !src.is_dir() {
        return Ok(false);
    }
    let mut any_changed = false;
    fs::create_dir_all(dest)?;
    for entry in fs::read_dir(src)? {
        let entry = entry?;
        let meta = entry.metadata()?;
        if meta.file_type().is_symlink() {
            continue;
        }
        let name = entry.file_name();
        let name_str = name.to_string_lossy();
        if is_scratch(&name_str) {
            continue;
        }
        let from_p = entry.path();
        let to_p = dest.join(&name);
        if meta.is_dir() {
            if copy_dir_plain(&from_p, &to_p)? {
                any_changed = true;
            }
        } else if meta.is_file() {
            let differs = if !to_p.is_file() {
                true
            } else {
                let m2 = fs::metadata(&to_p)?;
                m2.len() != meta.len() || !files_equal_streamed(&from_p, &to_p)?
            };
            if differs {
                fs::copy(&from_p, &to_p)?;
                any_changed = true;
            }
        }
    }
    Ok(any_changed)
}

/// Imports a Yogurt backup zip into `into` SQLite DB and copies any audio files into `meetings_dir`.
pub fn import_backup(
    into: &mut Connection,
    meetings_dir: &Path,
    zip_path: &Path,
    update_existing: bool,
) -> ImportResult {
    let work = std::env::temp_dir().join(format!("yogurt-reader-import-{}", uuid::Uuid::new_v4()));
    if fs::create_dir_all(&work).is_err() {
        return ImportResult { ok: false, added: 0, updated: 0, skipped: 0, error: Some("Could not create temporary folder.".into()) };
    }

    let result = (|| -> Result<ImportResult, String> {
        unpack_safe(zip_path, &work).map_err(|e| format!("Could not read backup zip: {e}"))?;

        let manifest_raw = fs::read_to_string(work.join("manifest.json"))
            .map_err(|_| "This file isn't a Yogurt backup (missing manifest.json).".to_string())?;
        let manifest: Manifest = serde_json::from_str(&manifest_raw)
            .map_err(|_| "This backup's manifest is invalid.".to_string())?;
        if manifest.format < 1 {
            return Err("This backup's format is invalid.".into());
        }
        if manifest.format > BACKUP_FORMAT {
            return Err("This backup was made by a newer version of Yogurt.".into());
        }

        let db_file = work.join("yogurt.db");
        if !db_file.is_file() {
            return Err("This backup is missing yogurt.db.".into());
        }
        let from = Connection::open_with_flags(&db_file, OpenFlags::SQLITE_OPEN_READ_ONLY)
            .map_err(|e| format!("Could not open backup database: {e}"))?;

        let from_tables = table_names(&from).map_err(|e| e.to_string())?;
        if !from_tables.contains("meetings") {
            return Err("This backup database is invalid.".into());
        }

        let (add_meetings, existing_meetings, skipped_total) =
            split_ids(into, &from, "meetings").map_err(|e| e.to_string())?;
        let has_folders = from_tables.contains("folder_meetings") && from_tables.contains("folders");
        let (add_folders, existing_folders, _) = if has_folders {
            split_ids(into, &from, "folders").map_err(|e| e.to_string())?
        } else {
            (Vec::new(), Vec::new(), 0)
        };
        let (add_convs, _, _) = split_ids(into, &from, "conversations").map_err(|e| e.to_string())?;

        // Copy audio for added meetings
        for id in &add_meetings {
            let src = work.join("meetings").join(id);
            let dst = meetings_dir.join(id);
            if src.is_dir() && !dst.exists() {
                let _ = copy_dir_plain(&src, &dst);
            }
        }

        let mut audio_updated = HashSet::new();
        if update_existing {
            for id in &existing_meetings {
                let trashed: bool = into
                    .query_row("SELECT trashed_at IS NOT NULL FROM meetings WHERE id = ?1", [id], |r| r.get(0))
                    .unwrap_or(false);
                if trashed {
                    continue;
                }
                let src = work.join("meetings").join(id);
                let dst = meetings_dir.join(id);
                if src.is_dir() {
                    if let Ok(true) = copy_dir_plain(&src, &dst) {
                        audio_updated.insert(id.clone());
                    }
                }
            }
        }

        let child_tables = meeting_child_tables(into).map_err(|e| e.to_string())?;
        let meeting_cols = common_cols(into, &from, "meetings").map_err(|e| e.to_string())?;
        let folder_cols = if has_folders { common_cols(into, &from, "folders").map_err(|e| e.to_string())? } else { Vec::new() };

        let mut child_col_map: HashMap<String, (String, Vec<String>)> = HashMap::new();
        for (tbl, fk_col) in &child_tables {
            if from_tables.contains(tbl) {
                let cols = common_cols(into, &from, tbl).map_err(|e| e.to_string())?;
                if !cols.is_empty() {
                    child_col_map.insert(tbl.clone(), (fk_col.clone(), cols));
                }
            }
        }

        let derived_tables: HashSet<&str> = ["library_sources", "library_chunks", "chat_turns"].into_iter().collect();
        let volatile_meeting: HashSet<usize> = meeting_cols
            .iter()
            .enumerate()
            .filter(|(_, c)| c.as_str() == "last_opened_at")
            .map(|(i, _)| i)
            .collect();

        let from_folder_ids: HashSet<String> = add_folders.iter().chain(existing_folders.iter()).cloned().collect();
        let mut updated_ids = Vec::new();

        let tx = into.transaction().map_err(|e| e.to_string())?;

        // 1. Folders
        for fid in &add_folders {
            let rows = read_rows(&from, "folders", "id", &folder_cols, fid).map_err(|e| e.to_string())?;
            for row in rows {
                insert_row(&tx, "folders", &folder_cols, &row).map_err(|e| e.to_string())?;
            }
        }
        if update_existing && !existing_folders.is_empty() {
            let upd_cols: Vec<String> = folder_cols.iter().filter(|c| c.as_str() != "id").cloned().collect();
            if !upd_cols.is_empty() {
                let set_clause = upd_cols.iter().map(|c| format!("{} = ?", q(c))).collect::<Vec<_>>().join(", ");
                let sql = format!("UPDATE folders SET {set_clause} WHERE id = ?");
                for fid in &existing_folders {
                    let inc = read_rows(&from, "folders", "id", &upd_cols, fid).map_err(|e| e.to_string())?;
                    let loc = read_rows(&tx, "folders", "id", &upd_cols, fid).map_err(|e| e.to_string())?;
                    if !inc.is_empty() && !rows_equal(&inc, &loc, &HashSet::new()) {
                        let mut vals = inc[0].clone();
                        vals.push(SqlValue::Text(fid.clone()));
                        tx.execute(&sql, rusqlite::params_from_iter(vals)).map_err(|e| e.to_string())?;
                    }
                }
            }
        }

        // 2. Added meetings + all their children
        for mid in &add_meetings {
            let mut mrows = read_rows(&from, "meetings", "id", &meeting_cols, mid).map_err(|e| e.to_string())?;
            for row in &mut mrows {
                normalize_row("meetings", &meeting_cols, row);
                insert_row(&tx, "meetings", &meeting_cols, row).map_err(|e| e.to_string())?;
            }
            for (tbl, (fk_col, cols)) in &child_col_map {
                let mut rows = read_rows(&from, tbl, fk_col, cols, mid).map_err(|e| e.to_string())?;
                for row in &mut rows {
                    normalize_row(tbl, cols, row);
                    if tbl == "folder_meetings" {
                        let placeholders = (0..cols.len()).map(|_| "?").collect::<Vec<_>>().join(", ");
                        let col_list = cols.iter().map(|c| q(c)).collect::<Vec<_>>().join(", ");
                        let _ = tx.execute(
                            &format!("INSERT OR IGNORE INTO folder_meetings ({col_list}) VALUES ({placeholders})"),
                            rusqlite::params_from_iter(row.iter()),
                        );
                    } else {
                        insert_row(&tx, tbl, cols, row).map_err(|e| e.to_string())?;
                    }
                }
            }
        }

        // 3. Updated existing meetings (when update_existing is on)
        if update_existing && !existing_meetings.is_empty() {
            let upd_mcols: Vec<String> = meeting_cols
                .iter()
                .filter(|c| c.as_str() != "id" && c.as_str() != "last_opened_at")
                .cloned()
                .collect();
            let set_clause = upd_mcols.iter().map(|c| format!("{} = ?", q(c))).collect::<Vec<_>>().join(", ");
            let upd_sql = format!("UPDATE meetings SET {set_clause} WHERE id = ?");

            for mid in &existing_meetings {
                let trashed: bool = tx
                    .query_row("SELECT trashed_at IS NOT NULL FROM meetings WHERE id = ?1", [mid], |r| r.get(0))
                    .unwrap_or(false);
                if trashed {
                    continue;
                }
                let mut inc_m = read_rows(&from, "meetings", "id", &meeting_cols, mid).map_err(|e| e.to_string())?;
                if inc_m.is_empty() {
                    continue;
                }
                for r in &mut inc_m {
                    normalize_row("meetings", &meeting_cols, r);
                }
                let loc_m = read_rows(&tx, "meetings", "id", &meeting_cols, mid).map_err(|e| e.to_string())?;
                let mut changed = !rows_equal(&inc_m, &loc_m, &volatile_meeting);

                let mut incoming_children: HashMap<String, Vec<Vec<SqlValue>>> = HashMap::new();
                for (tbl, (fk_col, cols)) in &child_col_map {
                    if derived_tables.contains(tbl.as_str()) {
                        continue;
                    }
                    let mut inc = read_rows(&from, tbl, fk_col, cols, mid).map_err(|e| e.to_string())?;
                    for r in &mut inc {
                        normalize_row(tbl, cols, r);
                    }
                    if !changed {
                        let loc = read_rows(&tx, tbl, fk_col, cols, mid).map_err(|e| e.to_string())?;
                        if !rows_equal(&inc, &loc, &HashSet::new()) {
                            changed = true;
                        }
                    }
                    incoming_children.insert(tbl.clone(), inc);
                }

                if !changed {
                    continue;
                }

                if !upd_mcols.is_empty() {
                    let mut vals: Vec<SqlValue> = upd_mcols
                        .iter()
                        .filter_map(|c| meeting_cols.iter().position(|x| x == c).map(|i| inc_m[0][i].clone()))
                        .collect();
                    vals.push(SqlValue::Text(mid.clone()));
                    tx.execute(&upd_sql, rusqlite::params_from_iter(vals)).map_err(|e| e.to_string())?;
                }

                for (tbl, (fk_col, cols)) in &child_col_map {
                    let Some(inc) = incoming_children.get(tbl) else { continue };
                    if tbl == "folder_meetings" {
                        for fid in &from_folder_ids {
                            tx.execute("DELETE FROM folder_meetings WHERE meeting_id = ?1 AND folder_id = ?2", [mid, fid])
                                .map_err(|e| e.to_string())?;
                        }
                        let placeholders = (0..cols.len()).map(|_| "?").collect::<Vec<_>>().join(", ");
                        let col_list = cols.iter().map(|c| q(c)).collect::<Vec<_>>().join(", ");
                        for row in inc {
                            let _ = tx.execute(
                                &format!("INSERT OR IGNORE INTO folder_meetings ({col_list}) VALUES ({placeholders})"),
                                rusqlite::params_from_iter(row.iter()),
                            );
                        }
                    } else {
                        tx.execute(&format!("DELETE FROM {} WHERE {} = ?1", q(tbl), q(fk_col)), [mid])
                            .map_err(|e| e.to_string())?;
                        for row in inc {
                            insert_row(&tx, tbl, cols, row).map_err(|e| e.to_string())?;
                        }
                    }
                }
                updated_ids.push(mid.clone());
            }
        }

        // 4. Link newly added folders to any existing meetings they contain in the backup
        if has_folders {
            for fid in &add_folders {
                let mut stmt = from.prepare("SELECT meeting_id, added_at FROM folder_meetings WHERE folder_id = ?1").map_err(|e| e.to_string())?;
                let links: Vec<(String, i64)> = stmt
                    .query_map([fid], |r| Ok((r.get(0)?, r.get(1)?)))
                    .map_err(|e| e.to_string())?
                    .filter_map(|r| r.ok())
                    .collect();
                for (mid, added_at) in links {
                    let _ = tx.execute(
                        "INSERT OR IGNORE INTO folder_meetings (folder_id, meeting_id, added_at)
                         SELECT ?1, ?2, ?3 WHERE EXISTS (SELECT 1 FROM meetings WHERE id = ?2)",
                        rusqlite::params![fid, mid, added_at],
                    );
                }
            }
        }

        // 5. Carry over conversations (so round-trip export preserves them cleanly)
        if !add_convs.is_empty() && from_tables.contains("conversations") {
            let ccols = common_cols(&tx, &from, "conversations").map_err(|e| e.to_string())?;
            let tcols = if from_tables.contains("conversation_turns") {
                common_cols(&tx, &from, "conversation_turns").map_err(|e| e.to_string())?
            } else {
                Vec::new()
            };
            for cid in &add_convs {
                for row in read_rows(&from, "conversations", "id", &ccols, cid).map_err(|e| e.to_string())? {
                    let _ = insert_row(&tx, "conversations", &ccols, &row);
                }
                if !tcols.is_empty() {
                    for row in read_rows(&from, "conversation_turns", "conversation_id", &tcols, cid).map_err(|e| e.to_string())? {
                        let _ = insert_row(&tx, "conversation_turns", &tcols, &row);
                    }
                }
            }
        }

        // 6. Merge people table
        if from_tables.contains("people") {
            let mut stmt = from.prepare("SELECT email, display_name, seen_names, first_seen, last_seen FROM people").map_err(|e| e.to_string())?;
            let people: Vec<(String, Option<String>, String, i64, i64)> = stmt
                .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)))
                .map_err(|e| e.to_string())?
                .filter_map(|r| r.ok())
                .collect();
            for (email, display_name, seen_names, first_seen, last_seen) in people {
                let sql = if update_existing {
                    "INSERT INTO people (email, display_name, seen_names, first_seen, last_seen) VALUES (?1, ?2, ?3, ?4, ?5)
                     ON CONFLICT(email) DO UPDATE SET display_name = coalesce(excluded.display_name, people.display_name),
                     first_seen = min(people.first_seen, excluded.first_seen), last_seen = max(people.last_seen, excluded.last_seen)"
                } else {
                    "INSERT INTO people (email, display_name, seen_names, first_seen, last_seen) VALUES (?1, ?2, ?3, ?4, ?5)
                     ON CONFLICT(email) DO UPDATE SET display_name = coalesce(people.display_name, excluded.display_name),
                     first_seen = min(people.first_seen, excluded.first_seen), last_seen = max(people.last_seen, excluded.last_seen)"
                };
                let _ = tx.execute(sql, rusqlite::params![email, display_name, seen_names, first_seen, last_seen]);
            }
        }

        tx.commit().map_err(|e| e.to_string())?;
        drop(from);

        let mut total_updated: HashSet<String> = updated_ids.into_iter().collect();
        for id in audio_updated {
            total_updated.insert(id);
        }
        let updated = total_updated.len();
        let skipped = skipped_total.saturating_sub(updated);

        Ok(ImportResult {
            ok: true,
            added: add_meetings.len(),
            updated,
            skipped,
            error: None,
        })
    })();

    let _ = fs::remove_dir_all(&work);
    match result {
        Ok(r) => r,
        Err(msg) => ImportResult { ok: false, added: 0, updated: 0, skipped: 0, error: Some(msg) },
    }
}

/// Exports a standard Yogurt-compatible backup zip (manifest.json + VACUUMed yogurt.db + optional audio).
pub fn export_backup(
    db: &Connection,
    meetings_dir: &Path,
    out_path: &Path,
    include_audio: bool,
) -> ExportResult {
    let work = std::env::temp_dir().join(format!("yogurt-reader-export-{}", uuid::Uuid::new_v4()));
    if fs::create_dir_all(&work).is_err() {
        return ExportResult { ok: false, meetings: 0, path: None, error: Some("Could not create temp directory.".into()) };
    }

    let result = (|| -> Result<ExportResult, String> {
        let snap_path = work.join("yogurt.db");
        let escaped = snap_path.to_string_lossy().replace('\'', "''");
        db.execute_batch(&format!("VACUUM INTO '{escaped}';"))
            .map_err(|e| format!("Could not snapshot database: {e}"))?;

        let snap = Connection::open(&snap_path).map_err(|e| e.to_string())?;
        snap.execute_batch(
            "PRAGMA foreign_keys = ON;
             DROP TABLE IF EXISTS companion_changes;
             DROP TABLE IF EXISTS companion_devices;
             DROP TABLE IF EXISTS companion_meta;
             DELETE FROM meetings WHERE trashed_at IS NOT NULL;
             VACUUM;",
        )
        .map_err(|e| e.to_string())?;

        let ids: Vec<String> = {
            let mut stmt = snap.prepare("SELECT id FROM meetings").map_err(|e| e.to_string())?;
            stmt.query_map([], |r| r.get(0))
                .map_err(|e| e.to_string())?
                .filter_map(|r| r.ok())
                .filter(|id: &String| is_safe_id(id))
                .collect()
        };
        let count = ids.len();
        drop(snap);

        let manifest = Manifest {
            format: BACKUP_FORMAT,
            app: env!("CARGO_PKG_VERSION").to_string(),
            created_at: now_ms(),
            meetings: count,
            include_audio: if include_audio { None } else { Some(false) },
        };
        let manifest_json = serde_json::to_string_pretty(&manifest).map_err(|e| e.to_string())?;
        fs::write(work.join("manifest.json"), manifest_json).map_err(|e| e.to_string())?;

        if let Some(parent) = out_path.parent() {
            fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        let staging = out_path.with_extension("zip.tmp");
        let audio_src = if include_audio { Some((meetings_dir, ids.as_slice())) } else { None };
        pack_dir(&work, audio_src, &staging).map_err(|e| format!("Could not write zip: {e}"))?;
        let _ = fs::remove_file(out_path);
        fs::rename(&staging, out_path).map_err(|e| format!("Could not finalize backup file: {e}"))?;

        Ok(ExportResult {
            ok: true,
            meetings: count,
            path: Some(out_path.to_string_lossy().to_string()),
            error: None,
        })
    })();

    let _ = fs::remove_dir_all(&work);
    match result {
        Ok(r) => r,
        Err(msg) => ExportResult { ok: false, meetings: 0, path: None, error: Some(msg) },
    }
}

fn is_precompressed_media(path: &Path) -> bool {
    matches!(
        path.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase().as_str(),
        "ogg" | "m4a" | "mp3" | "opus" | "aac" | "flac" | "zip"
    )
}

fn write_file_to_zip(zip: &mut ZipWriter<File>, name: &str, path: &Path) -> std::io::Result<()> {
    let method = if is_precompressed_media(path) {
        CompressionMethod::Stored
    } else {
        CompressionMethod::Deflated
    };
    let options = SimpleFileOptions::default().compression_method(method);
    zip.start_file(name, options).map_err(std::io::Error::other)?;
    let mut f = File::open(path)?;
    std::io::copy(&mut f, zip)?;
    Ok(())
}

fn pack_dir(root: &Path, audio_src: Option<(&Path, &[String])>, archive_path: &Path) -> std::io::Result<()> {
    let file = File::create(archive_path)?;
    let mut zip = ZipWriter::new(file);
    pack_recursive(root, root, "", &mut zip)?;
    if let Some((meetings_dir, ids)) = audio_src {
        for id in ids {
            let src = meetings_dir.join(id);
            if src.is_dir() {
                let prefix = format!("meetings/{id}/");
                pack_recursive(&src, &src, &prefix, &mut zip)?;
            }
        }
    }
    zip.finish().map_err(std::io::Error::other)?;
    Ok(())
}

fn pack_recursive(
    root: &Path,
    cur: &Path,
    prefix: &str,
    zip: &mut ZipWriter<File>,
) -> std::io::Result<()> {
    for entry in fs::read_dir(cur)? {
        let entry = entry?;
        let meta = entry.metadata()?;
        if meta.file_type().is_symlink() {
            continue;
        }
        let name_os = entry.file_name();
        let name_str = name_os.to_string_lossy();
        if is_scratch(&name_str) {
            continue;
        }
        let path = entry.path();
        let rel = path.strip_prefix(root).unwrap_or(&path);
        let rel_unix = rel.to_string_lossy().replace('\\', "/");
        if meta.is_dir() {
            pack_recursive(root, &path, prefix, zip)?;
        } else if meta.is_file() {
            let entry_name = if prefix.is_empty() {
                rel_unix
            } else {
                format!("{prefix}{rel_unix}")
            };
            write_file_to_zip(zip, &entry_name, &path)?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::Store;

    #[test]
    fn roundtrip_export_and_updating_import() {
        let root = std::env::temp_dir().join(format!("yogurt-backup-test-{}", uuid::Uuid::new_v4()));
        let src_dir = root.join("src");
        let dst_dir = root.join("dst");
        let zip_path = root.join("Yogurt backup.zip");

        let src = Store::open(&src_dir.join("yogurt.db")).unwrap();
        let f = src.create_folder("Work", "briefcase", "blue").unwrap();
        src.db.execute(
            "INSERT INTO meetings (id, title, started_at, attendees, state) VALUES ('m-1', 'Standup', 1700000000000, '[]', 'done')",
            [],
        ).unwrap();
        src.save_notes("m-1", "enhanced", "## Summary\nInitial summary").unwrap();
        src.db.execute(
            "INSERT INTO segments (meeting_id, track, start_ms, end_ms, text, speaker, hidden) VALUES ('m-1', 'me', 0, 2000, 'Hello team', 'me', 0)",
            [],
        ).unwrap();
        src.set_meeting_folder("m-1", &f.id, true).unwrap();

        let exp = export_backup(&src.db, &src_dir.join("meetings"), &zip_path, false);
        assert!(exp.ok);
        assert_eq!(exp.meetings, 1);

        let mut dst = Store::open(&dst_dir.join("yogurt.db")).unwrap();
        let imp1 = import_backup(&mut dst.db, &dst_dir.join("meetings"), &zip_path, true);
        assert!(imp1.ok);
        assert_eq!(imp1.added, 1);
        assert_eq!(imp1.updated, 0);

        // Update summary in source, re-export, and sync with update_existing = true
        src.save_notes("m-1", "enhanced", "## Summary\nUpdated summary details").unwrap();
        let exp2 = export_backup(&src.db, &src_dir.join("meetings"), &zip_path, false);
        assert!(exp2.ok);

        let imp2 = import_backup(&mut dst.db, &dst_dir.join("meetings"), &zip_path, true);
        assert!(imp2.ok);
        assert_eq!(imp2.added, 0);
        assert_eq!(imp2.updated, 1);

        let detail = dst.get_meeting_detail(&dst_dir.join("meetings"), "m-1").unwrap().unwrap();
        assert!(detail.notes.enhanced.contains("Updated summary details"));
        assert_eq!(detail.segments.len(), 1);
        assert_eq!(detail.folders.len(), 1);

        drop(src);
        drop(dst);
        let _ = fs::remove_dir_all(&root);
    }
}
