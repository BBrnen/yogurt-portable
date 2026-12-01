import { readDraftLines } from './store'
import { segmentSpeaker } from './speakerName'
import { migrateMeetingChats } from './library/store'
import backupFormat from '../shared/backupFormat.json'
import { backfillPeople, mergePeople } from './people'
import { normalizedEmail } from '../shared/people'
import { isLocale } from '../shared/i18n'
import { cleanJargon } from '../shared/jargon'
import { SPOKEN, type Spoken } from '../shared/spoken'
import { constants, existsSync } from 'node:fs'
import { cp, lstat, mkdir, mkdtemp, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { isId } from './ipcArgs'
import { pack, unpack } from './zip'

/**
 * A backup is one zip: manifest.json, a snapshot of yogurt.db and (unless audio is left out) meetings/<id>/ with each
 * meeting's recordings. Importing adds missing meetings by default; with updateExisting on, it also updates existing
 * meetings, folders, conversations and recordings whose content changed in the backup, without deleting local-only data.
 */
export const BACKUP_FORMAT = backupFormat.format
export type BackupPreferences = { myName?: string; jargon?: string[]; spoken?: Spoken; summaryLanguage?: string }
export type Manifest = {
  format: number; app: string; createdAt: number; meetings: number
  showRecordingPill?: boolean; includeAudio?: boolean; preferences?: BackupPreferences
}
export type ImportResult =
  | { ok: true; added: number; updated?: number; skipped: number; showRecordingPill?: boolean; preferences?: BackupPreferences }
  | { ok: false; error: 'newer' | 'invalid' | 'failed' }

type Row = Record<string, string | number | bigint | null | Uint8Array>
const q = (name: string) => `"${name.replace(/"/g, '""')}"`
const tables = (db: DatabaseSync) => new Set((db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Row[]).map((r) => String(r.name)))
const columns = (db: DatabaseSync, table: string) => db.prepare(`PRAGMA table_info(${q(table)})`).all() as Array<{ name: string; type: string; pk: number }>

export function checkManifest(raw: unknown): 'ok' | 'newer' | 'invalid' {
  const f = raw && typeof raw === 'object' ? (raw as { format?: unknown }).format : undefined
  if (!Number.isInteger(f) || (f as number) < 1) return 'invalid'
  return (f as number) > BACKUP_FORMAT ? 'newer' : 'ok'
}

/** Keeps only valid, non-machine-specific preferences from a manifest (or undefined when none). */
export function cleanPreferences(raw: unknown): BackupPreferences | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const o = raw as Record<string, unknown>
  const out: BackupPreferences = {}
  if (typeof o.myName === 'string') {
    const name = o.myName.replace(/\s+/g, ' ').trim().slice(0, 80)
    if (name) out.myName = name
  }
  if (Array.isArray(o.jargon)) {
    const jargon = cleanJargon(o.jargon)
    if (jargon.length) out.jargon = jargon
  }
  if (typeof o.spoken === 'string' && SPOKEN.includes(o.spoken as Spoken)) out.spoken = o.spoken as Spoken
  if (typeof o.summaryLanguage === 'string' && (o.summaryLanguage === '' || isLocale(o.summaryLanguage))) out.summaryLanguage = o.summaryLanguage
  return Object.keys(out).length ? out : undefined
}

/**
 * The tables whose rows belong to one meeting, found from the schema (a foreign key to meetings), so a table or
 * column added later is in backups without anyone remembering to list it. test/backup.test.ts fails when a table
 * that is not tied to a meeting appears, so whoever adds one decides what a backup does with it.
 */
export function meetingTables(db: DatabaseSync): Array<{ table: string; column: string }> {
  return [...tables(db)].filter((t) => !t.startsWith('sqlite_')).flatMap((table) => {
    const fk = (db.prepare(`PRAGMA foreign_key_list(${q(table)})`).all() as Array<{ table: string; from: string }>).find((k) => k.table === 'meetings')
    return fk ? [{ table, column: fk.from }] : []
  })
}

/**
 * Tables not tied to a meeting that a backup still carries, each with the column that says whose rows they are: the
 * chats across meetings (a conversation and its turns, library/store.ts) and folders (a meeting's place in one is in
 * folder_meetings, a meeting table). A conversation or folder is added whole when it isn't here.
 */
export function carriedTables(db: DatabaseSync): Array<{ table: string; column: string }> {
  const have = tables(db)
  return [{ table: 'conversations', column: 'id' }, { table: 'conversation_turns', column: 'conversation_id' }, { table: 'folders', column: 'id' }].filter((t) => have.has(t.table))
}

/** ids in the backup's table that are not here (and are safe as folder names), plus exact-id matches already here */
function splitIds(into: DatabaseSync, from: DatabaseSync, table = 'meetings'): { add: string[]; existing: string[]; skipped: number } {
  if (!tables(from).has(table) || !tables(into).has(table)) return { add: [], existing: [], skipped: 0 }
  const ids = (from.prepare(`SELECT id FROM ${q(table)}`).all() as Row[]).map((r) => r.id).filter(isId)
  const here = into.prepare(`SELECT 1 FROM ${q(table)} WHERE id = ?`)
  const provenance = table === 'meetings' && [into, from].every((db) => ['source', 'source_id'].every((c) => columns(db, table).some((col) => col.name === c)))
  const source = provenance ? from.prepare('SELECT source, source_id FROM meetings WHERE id = ?') : undefined
  const imported = provenance ? into.prepare('SELECT 1 FROM meetings WHERE source = ? AND source_id = ?') : undefined
  const add: string[] = [], existing: string[] = []
  for (const id of ids) {
    if (here.get(id)) { existing.push(id); continue }
    const r = source?.get(id) as Row | undefined
    if (r?.source != null && r.source_id != null && imported?.get(r.source, r.source_id)) continue
    add.push(id)
  }
  return { add, existing, skipped: ids.length - add.length }
}

/** how each table's rows of one id are read from the backup and written here, by the columns both sides have */
function plans(into: DatabaseSync, from: DatabaseSync, list: Array<{ table: string; column: string }>) {
  const theirs = tables(from)
  return list.filter((t) => theirs.has(t.table) && columns(from, t.table).some((c) => c.name === t.column)).map(({ table, column }) => {
    const mine = columns(into, table)
    const pks = mine.filter((c) => c.pk > 0)
    const ownNumber = pks.length === 1 && pks[0].type.toUpperCase() === 'INTEGER' ? pks[0].name : undefined
    const have = new Set(columns(from, table).map((c) => c.name))
    const cols = mine.map((c) => c.name).filter((c) => have.has(c) && c !== ownNumber)
    return {
      table, column, cols,
      read: from.prepare(`SELECT ${cols.map(q).join(', ')} FROM ${q(table)} WHERE ${q(column)} = ?`),
      readLocal: into.prepare(`SELECT ${cols.map(q).join(', ')} FROM ${q(table)} WHERE ${q(column)} = ?`),
      write: into.prepare(`INSERT INTO ${q(table)} (${cols.map(q).join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`),
    }
  })
}

/** Normalizes a row coming out of a backup so inserts and comparisons agree. */
function normalizeRow(table: string, row: Row, lettered: boolean): Row {
  const out: Row = { ...row }
  // a meeting that was recording when the backup was made stopped there, as after a crash
  if (table === 'meetings' && out.state === 'recording') out.state = 'stopped'
  if (table === 'segments') out.speaker = lettered && out.track === 'them' ? null : segmentSpeaker(out.speaker)
  if (table === 'transcription_drafts') out.payload = JSON.stringify(readDraftLines(out.payload))
  return out
}

function sameValue(a: Row[string] | undefined, b: Row[string] | undefined): boolean {
  if (a === b) return true
  if (a instanceof Uint8Array && b instanceof Uint8Array) {
    return a.byteLength === b.byteLength && Buffer.from(a.buffer, a.byteOffset, a.byteLength).equals(Buffer.from(b.buffer, b.byteOffset, b.byteLength))
  }
  return false
}

function sameRows(a: Row[], b: Row[], cols: string[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    for (const c of cols) if (!sameValue(a[i][c], b[i][c])) return false
  }
  return true
}

/** Local UI timestamp and derived/legacy tables should not cause unchanged meetings to look modified. */
const VOLATILE_MEETING_COLS = new Set(['last_opened_at'])
const DERIVED_MEETING_TABLES = new Set(['library_sources', 'library_chunks'])
/** Legacy per-meeting chat table: migrated into conversations on first import, never overwritten on update. */
const LEGACY_MEETING_TABLES = new Set(['chat_turns'])

function writeRow(into: DatabaseSync, p: ReturnType<typeof plans>[number], row: Row, lettered: boolean) {
  const norm = normalizeRow(p.table, row, lettered)
  const r = p.write.run(...p.cols.map((c) => norm[c]))
  // the insert trigger puts every line in search; hidden echo lines come out again, as addSegments does
  if (p.table === 'segments') {
    const s = into.prepare('SELECT hidden, text FROM segments WHERE rowid = ?').get(r.lastInsertRowid) as Row | undefined
    if (s && Number(s.hidden) === 1) into.prepare("INSERT INTO segments_fts(segments_fts, rowid, text) VALUES ('delete', ?, ?)").run(r.lastInsertRowid, s.text)
  }
}

export type MergeOptions = { updateExisting?: boolean }
export type MergeResult = { added: string[]; updated?: string[]; skipped: number }

/**
 * Copies the backup's new meetings, and every row of theirs, into this database in one transaction: all of it or none.
 * Rows go by the columns both sides have, so an older backup gets this version's defaults and a newer one's extra
 * columns are left out. A table's own number id is given out again here (the backup's may already be taken).
 * Conversations and folders that aren't here come along the same way (carriedTables); by default a meeting, folder or
 * conversation already here is never changed. With updateExisting on, existing meetings/folders/conversations whose
 * content changed in the backup are updated in place while keeping local-only items untouched.
 * People merge separately by email (local display-name overrides win unless updateExisting is on).
 */
export function mergeBackup(into: DatabaseSync, from: DatabaseSync, o?: MergeOptions): MergeResult {
  const updateExisting = o?.updateExisting === true
  const meetingsSplit = splitIds(into, from)
  const { add, existing, skipped } = meetingsSplit
  const chatsSplit = splitIds(into, from, 'conversations')
  const hasFolders = tables(from).has('folder_meetings')
  const foldersSplit = hasFolders ? splitIds(into, from, 'folders') : { add: [], existing: [], skipped: 0 }
  const chats = chatsSplit.add
  const folders = foldersSplit.add
  if (!add.length && !chats.length && !folders.length
    && !(updateExisting && (existing.length || chatsSplit.existing.length || foldersSplit.existing.length))
    && !tables(from).has('people') && !tables(from).has('own_emails')) {
    return updateExisting ? { added: [], updated: [], skipped } : { added: [], skipped }
  }
  // a backup from when voices had letters (Speaker A, B): those lines come in as Them, as this database's own did
  const lettered = tables(from).has('speakers')
  const plan = plans(into, from, [{ table: 'meetings', column: 'id' }, ...meetingTables(into)])
  const carried = plans(into, from, carriedTables(into))
  const chatTables = carried.filter((p) => p.table !== 'folders'), folderTable = carried.filter((p) => p.table === 'folders')
  const updated: string[] = []
  into.exec('BEGIN')
  try {
    // folders first, so new and updated meetings' places in them have somewhere to go
    for (const id of folders) for (const p of folderTable) for (const row of p.read.all(id) as Row[]) p.write.run(...p.cols.map((c) => row[c]))
    if (updateExisting && foldersSplit.existing.length && folderTable.length) {
      const fp = folderTable[0]
      const updateCols = fp.cols.filter((c) => c !== 'id')
      if (updateCols.length) {
        const updateFolder = into.prepare(`UPDATE folders SET ${updateCols.map((c) => `${q(c)} = ?`).join(', ')} WHERE id = ?`)
        for (const fid of foldersSplit.existing) {
          const incoming = fp.read.all(fid) as Row[]
          const local = fp.readLocal.all(fid) as Row[]
          if (incoming.length && !sameRows(incoming, local, updateCols)) {
            updateFolder.run(...updateCols.map((c) => incoming[0][c]), fid)
          }
        }
      }
    }

    for (const id of add) {
      for (const p of plan) {
        for (const row of p.read.all(id) as Row[]) writeRow(into, p, row, lettered)
      }
    }

    if (updateExisting && existing.length) {
      const meetingPlan = plan.find((p) => p.table === 'meetings')!
      const childPlans = plan.filter((p) => p.table !== 'meetings' && !LEGACY_MEETING_TABLES.has(p.table))
      const meetingUpdateCols = meetingPlan.cols.filter((c) => c !== 'id' && !VOLATILE_MEETING_COLS.has(c))
      const updateMeeting = meetingUpdateCols.length
        ? into.prepare(`UPDATE meetings SET ${meetingUpdateCols.map((c) => `${q(c)} = ?`).join(', ')} WHERE id = ?`)
        : undefined
      const localState = into.prepare('SELECT state, trashed_at FROM meetings WHERE id = ?')
      const fromFolderIds = new Set(hasFolders ? [...foldersSplit.add, ...foldersSplit.existing] : [])
      const folderLinkInsert = into.prepare('INSERT OR IGNORE INTO folder_meetings (folder_id, meeting_id, added_at) SELECT ?, ?, ? WHERE EXISTS (SELECT 1 FROM folders WHERE id = ?)')
      const deleteByTable = new Map(childPlans.filter((p) => p.table !== 'folder_meetings')
        .map((p) => [p.table, into.prepare(`DELETE FROM ${q(p.table)} WHERE ${q(p.column)} = ?`)]))

      for (const id of existing) {
        const cur = localState.get(id) as Row | undefined
        // never overwrite a meeting currently recording or explicitly moved to the Trash on this computer
        if (!cur || cur.state === 'recording' || cur.trashed_at != null) continue
        const incomingMeeting = (meetingPlan.read.all(id) as Row[]).map((r) => normalizeRow('meetings', r, lettered))
        const localMeeting = meetingPlan.readLocal.all(id) as Row[]
        if (!incomingMeeting.length) continue
        let changed = !sameRows(incomingMeeting, localMeeting, meetingUpdateCols)
        const childIncoming = new Map<string, Row[]>()
        for (const p of childPlans) {
          const inc = (p.read.all(id) as Row[]).map((r) => normalizeRow(p.table, r, lettered))
          childIncoming.set(p.table, inc)
          if (changed || DERIVED_MEETING_TABLES.has(p.table)) continue
          if (p.table === 'folder_meetings') {
            const incIds = inc.map((r) => String(r.folder_id)).filter((fid) => fromFolderIds.has(fid)).sort()
            const locIds = (p.readLocal.all(id) as Row[]).map((r) => String(r.folder_id)).filter((fid) => fromFolderIds.has(fid)).sort()
            if (incIds.length !== locIds.length || incIds.some((v, i) => v !== locIds[i])) changed = true
          } else {
            const loc = p.readLocal.all(id) as Row[]
            if (!sameRows(inc, loc, p.cols)) changed = true
          }
        }
        if (!changed) continue
        if (updateMeeting) updateMeeting.run(...meetingUpdateCols.map((c) => incomingMeeting[0][c]), id)
        for (const p of childPlans) {
          const inc = childIncoming.get(p.table) ?? []
          if (p.table === 'folder_meetings') {
            // update memberships for folders known to the backup; keep memberships in folders created only on this PC
            for (const fid of fromFolderIds) into.prepare('DELETE FROM folder_meetings WHERE meeting_id = ? AND folder_id = ?').run(id, fid)
            for (const row of inc) folderLinkInsert.run(row.folder_id, id, row.added_at, row.folder_id)
          } else {
            deleteByTable.get(p.table)!.run(id)
            for (const row of inc) writeRow(into, p, row, lettered)
          }
        }
        updated.push(id)
      }
    }

    for (const id of chats) for (const p of chatTables) for (const row of p.read.all(id) as Row[]) p.write.run(...p.cols.map((c) => row[c]))
    if (updateExisting && chatsSplit.existing.length) {
      const convPlan = chatTables.find((p) => p.table === 'conversations')
      const turnPlan = chatTables.find((p) => p.table === 'conversation_turns')
      if (convPlan) {
        const updateCols = convPlan.cols.filter((c) => c !== 'id' && c !== 'current_key')
        const updateConv = updateCols.length
          ? into.prepare(`UPDATE conversations SET ${updateCols.map((c) => `${q(c)} = ?`).join(', ')} WHERE id = ?`)
          : undefined
        const deleteTurns = turnPlan ? into.prepare('DELETE FROM conversation_turns WHERE conversation_id = ?') : undefined
        for (const cid of chatsSplit.existing) {
          const incConv = convPlan.read.all(cid) as Row[]
          const locConv = convPlan.readLocal.all(cid) as Row[]
          if (!incConv.length) continue
          const incTurns = turnPlan ? (turnPlan.read.all(cid) as Row[]) : []
          const locTurns = turnPlan ? (turnPlan.readLocal.all(cid) as Row[]) : []
          const changed = !sameRows(incConv, locConv, updateCols) || (!!turnPlan && !sameRows(incTurns, locTurns, turnPlan.cols))
          if (!changed) continue
          if (updateConv) updateConv.run(...updateCols.map((c) => incConv[0][c]), cid)
          if (turnPlan && deleteTurns) {
            deleteTurns.run(cid)
            for (const row of incTurns) turnPlan.write.run(...turnPlan.cols.map((c) => row[c]))
          }
        }
      }
    }

    // a folder new here holds every meeting it held in the backup, meetings already here too (nothing of theirs changes)
    const link = into.prepare('INSERT OR IGNORE INTO folder_meetings (folder_id, meeting_id, added_at) SELECT ?, ?, ? WHERE EXISTS (SELECT 1 FROM meetings WHERE id = ?)')
    for (const fid of folders) {
      for (const r of from.prepare('SELECT meeting_id, added_at FROM folder_meetings WHERE folder_id = ?').all(fid) as Row[]) link.run(fid, r.meeting_id, r.added_at, r.meeting_id)
    }
    migrateMeetingChats(into)
    if (tables(from).has('own_emails')) {
      const save = into.prepare('INSERT OR IGNORE INTO own_emails (email) VALUES (?)')
      for (const row of from.prepare('SELECT email FROM own_emails').all()) {
        const email = normalizedEmail(row.email)
        if (email) save.run(email)
      }
    }
    mergePeople(into, from, updateExisting)
    backfillPeople(into)
    into.exec('COMMIT')
  } catch (e) { into.exec('ROLLBACK'); throw e }
  if (updateExisting) return { added: add, updated, skipped: skipped - updated.length }
  return { added: add, skipped }
}

/** the live copy older versions kept for telling voices apart, and a file still being written: scratch, not a recording */
const scratch = (name: string) => name.endsWith('.f32') || name.endsWith('.part')
// Cleanup cannot undo a committed export/import or replace the original failure.
const cleanup = (dir: string) => rm(dir, { recursive: true, force: true }).catch((e) => console.warn('backup cleanup failed', dir, e))

/** Everything to one zip: a snapshot of the database (safe while Yogurt runs), each meeting's recordings (unless includeAudio is false), and a manifest */
export async function exportBackup(o: {
  db: DatabaseSync; meetingsDir: string; out: string; appVersion: string; now?: number
  showRecordingPill?: boolean; includeAudio?: boolean; preferences?: BackupPreferences
}): Promise<{ meetings: number }> {
  const includeAudio = o.includeAudio !== false
  const work = await mkdtemp(join(tmpdir(), 'yogurt-export-'))
  let staging: string | undefined
  try {
    const file = join(work, 'yogurt.db')
    o.db.exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`)
    const snap = new DatabaseSync(file)
    // meetings in the Trash are on their way out: not in the backup (their rows go with them by ON DELETE CASCADE)
    snap.exec('PRAGMA foreign_keys = ON')
    // the iPhone pairing and what it has fetched belong to this Mac: never in a backup (triggers first, they write the log)
    for (const r of snap.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'companion\\_%' ESCAPE '\\'").all() as Row[]) snap.exec(`DROP TRIGGER "${String(r.name)}"`)
    snap.exec('DROP TABLE IF EXISTS companion_changes; DROP TABLE IF EXISTS companion_devices; DROP TABLE IF EXISTS companion_meta')
    if (columns(snap, 'meetings').some((c) => c.name === 'trashed_at')) snap.prepare('DELETE FROM meetings WHERE trashed_at IS NOT NULL').run()
    // and VACUUM so none of it is left in the file's free pages
    snap.exec('VACUUM')
    const ids = (snap.prepare('SELECT id FROM meetings').all() as Row[]).map((r) => r.id).filter(isId)
    snap.close()
    if (includeAudio) {
      for (const id of ids) {
        const src = join(o.meetingsDir, id)
        if (!existsSync(src)) continue
        // a clone on the Mac's disk: instant, and no extra space until one side changes
        try {
          await cp(src, join(work, 'meetings', id), { recursive: true, mode: constants.COPYFILE_FICLONE, filter: (s) => !scratch(s) })
        } catch (e) {
          // Recordings can be deleted during export; the saved text still makes a complete backup.
          if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
        }
      }
    }
    const prefs = cleanPreferences(o.preferences)
    const manifest: Manifest = {
      format: BACKUP_FORMAT, app: o.appVersion, createdAt: o.now ?? Date.now(), meetings: ids.length,
      ...(o.showRecordingPill !== undefined ? { showRecordingPill: o.showRecordingPill } : {}),
      ...(includeAudio ? {} : { includeAudio: false }),
      ...(prefs ? { preferences: prefs } : {}),
    }
    await writeFile(join(work, 'manifest.json'), JSON.stringify(manifest, null, 2))
    // Keep the previous backup until its replacement is complete. Stage beside the
    // destination so the final rename stays atomic, including on an external disk.
    staging = await mkdtemp(join(dirname(o.out), '.yogurt-backup-'))
    const archive = join(staging, 'backup.zip')
    await pack(work, archive)
    await rename(archive, o.out)
    return { meetings: ids.length }
  } finally {
    await Promise.all([
      cleanup(work),
      staging ? cleanup(staging) : Promise.resolve(),
    ])
  }
}

/** only plain files and folders come out of a backup: a link could point anywhere on the computer */
const plainOnly = async (s: string) => !(await lstat(s)).isSymbolicLink()

/** Plain relative file paths inside a directory, skipping links and scratch files. */
async function plainFiles(root: string, rel = ''): Promise<string[]> {
  const dir = rel ? join(root, rel) : root
  const out: string[] = []
  for (const e of await readdir(dir, { withFileTypes: true })) {
    if (e.isSymbolicLink()) continue
    const next = rel ? join(rel, e.name) : e.name
    if (e.isDirectory()) out.push(...await plainFiles(root, next))
    else if (e.isFile() && !scratch(e.name)) out.push(next)
  }
  return out
}

async function filesDiffer(a: string, b: string): Promise<boolean> {
  if (!existsSync(b)) return true
  const [sa, sb] = await Promise.all([stat(a), stat(b)])
  if (sa.size !== sb.size) return true
  const [ba, bb] = await Promise.all([readFile(a), readFile(b)])
  return !ba.equals(bb)
}

/**
 * Adds missing meetings, recordings first. With updateExisting on, updates existing meetings and any new or changed
 * recordings from the backup too. A failed merge rolls back database rows and restores any touched audio folders.
 */
export async function importBackup(o: { db: DatabaseSync; meetingsDir: string; zip: string; updateExisting?: boolean }): Promise<ImportResult> {
  const updateExisting = o.updateExisting === true
  let work: string | undefined
  let rollbackDir: string | undefined
  const copied: string[] = []
  const replaced: Array<{ dest: string; backup: string }> = []
  let from: DatabaseSync | undefined
  try {
    work = await mkdtemp(join(tmpdir(), 'yogurt-import-'))
    // Extraction can fail for disk or permission errors; that does not prove the archive is invalid.
    await unpack(o.zip, work)
    let manifest: string
    try {
      manifest = await readFile(join(work, 'manifest.json'), 'utf8')
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return { ok: false, error: 'invalid' }
      throw e
    }
    let raw: unknown
    try { raw = JSON.parse(manifest) } catch { return { ok: false, error: 'invalid' } }
    const ok = checkManifest(raw)
    if (ok !== 'ok') return { ok: false, error: ok }
    from = new DatabaseSync(join(work, 'yogurt.db'), { readOnly: true })
    if (!tables(from).has('meetings') || !columns(from, 'meetings').some((c) => c.name === 'id')) return { ok: false, error: 'invalid' }
    const { add, existing } = splitIds(o.db, from)
    for (const id of add) {
      const src = join(work, 'meetings', id), dest = join(o.meetingsDir, id)
      if (!existsSync(src) || existsSync(dest)) continue
      await mkdir(o.meetingsDir, { recursive: true })
      copied.push(dest)
      await cp(src, dest, { recursive: true, filter: plainOnly })
    }
    const audioUpdated = new Set<string>()
    if (updateExisting && existing.length) {
      const localState = o.db.prepare('SELECT state, trashed_at FROM meetings WHERE id = ?')
      for (const id of existing) {
        const cur = localState.get(id) as Row | undefined
        if (!cur || cur.state === 'recording' || cur.trashed_at != null) continue
        const src = join(work, 'meetings', id), dest = join(o.meetingsDir, id)
        if (!existsSync(src)) continue
        const files = await plainFiles(src)
        const changedFiles: string[] = []
        for (const rel of files) if (await filesDiffer(join(src, rel), join(dest, rel))) changedFiles.push(rel)
        if (!changedFiles.length) continue
        await mkdir(o.meetingsDir, { recursive: true })
        if (existsSync(dest)) {
          rollbackDir ??= await mkdtemp(join(tmpdir(), 'yogurt-import-rollback-'))
          const saved = join(rollbackDir, id)
          await cp(dest, saved, { recursive: true })
          replaced.push({ dest, backup: saved })
        } else {
          copied.push(dest)
        }
        for (const rel of changedFiles) {
          const target = join(dest, rel)
          await mkdir(dirname(target), { recursive: true })
          await cp(join(src, rel), target, { force: true })
        }
        audioUpdated.add(id)
      }
    }
    const r = mergeBackup(o.db, from, updateExisting ? { updateExisting: true } : undefined)
    const pill = (raw as Manifest).showRecordingPill
    const preferences = cleanPreferences((raw as Manifest).preferences)
    if (updateExisting) {
      const updatedSet = new Set([...(r.updated ?? []), ...audioUpdated])
      const audioOnlyCount = [...audioUpdated].filter((id) => !(r.updated ?? []).includes(id)).length
      return {
        ok: true, added: r.added.length, updated: updatedSet.size, skipped: Math.max(0, r.skipped - audioOnlyCount),
        ...(typeof pill === 'boolean' && { showRecordingPill: pill }),
        ...(preferences && { preferences }),
      }
    }
    return {
      ok: true, added: r.added.length, skipped: r.skipped,
      ...(typeof pill === 'boolean' && { showRecordingPill: pill }),
      ...(preferences && { preferences }),
    }
  } catch (e) {
    console.error('import failed', e)
    for (const d of copied) await cleanup(d)
    for (const { dest, backup } of replaced) {
      await cleanup(dest)
      await cp(backup, dest, { recursive: true }).catch((err) => console.warn('backup audio restore failed', dest, err))
    }
    return { ok: false, error: 'failed' }
  } finally {
    try { from?.close() } catch (e) { console.warn('backup database close failed', e) }
    await Promise.all([
      work ? cleanup(work) : Promise.resolve(),
      rollbackDir ? cleanup(rollbackDir) : Promise.resolve(),
    ])
  }
}
