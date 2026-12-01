import { app, dialog, ipcMain, shell, type BrowserWindow } from 'electron'
import { existsSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { exportBackup, importBackup, type BackupPreferences } from './backup'
import { isFake } from './paths'
import { loadSettings, updateSettings } from './settings'
import { t } from '../shared/i18n'
import type { BackupStatus } from '../shared/types'

const pad = (n: number) => String(n).padStart(2, '0')
const today = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`

/** Fixed name used by one-click folder export/import and MCP export_backup, atomically replaced each time. */
export const DEFAULT_BACKUP_FILE = 'Yogurt backup.zip'

/** Plain filename only (no folders, drives, hidden dot-files or control characters); ensures a .zip suffix. */
export function safeBackupFilename(raw?: string): string | null {
  if (raw === undefined) return DEFAULT_BACKUP_FILE
  const trimmed = raw.trim()
  if (!trimmed || trimmed.length > 120) return null
  if (/[\\/:\0*?<>|"\u0000-\u001f\u007f]/.test(trimmed) || trimmed.startsWith('.') || trimmed.includes('..')) return null
  return /\.zip$/i.test(trimmed) ? trimmed : `${trimmed}.zip`
}

export type FolderExportResult =
  | { ok: true; path: string; meetings: number; includeAudio: boolean; bytes: number; createdAt: number }
  | { ok: false; error: 'no-folder' | 'recording' | 'unsaved' | 'bad-name' | 'failed'; meetingId?: string }

/**
 * Backup in Settings (and shared with MCP export_backup). The window never passes arbitrary file paths:
 * paths come from the OS save/open panel or the user-chosen Backup folder (tests can set YOGURT_BACKUP_PATH
 * and YOGURT_BACKUP_FOLDER), and Show in Finder shows only the file just written.
 */
export function hookBackup(d: {
  db: DatabaseSync; meetingsDir: string; settingsFile: string
  window: () => BrowserWindow | undefined; recording: () => boolean
  getRecordingPill(): boolean; setRecordingPill(on: boolean): void
  getPreferences?: () => BackupPreferences
  applyPreferences?: (prefs: BackupPreferences, updateExisting: boolean) => void
  changed: () => void; beforeExport: () => string | undefined
}) {
  let last: string | undefined
  const fakePath = () => (isFake() ? process.env.YOGURT_BACKUP_PATH : undefined)
  const fakeFolder = () => (isFake() ? process.env.YOGURT_BACKUP_FOLDER : undefined)
  const readSettings = () => loadSettings(d.settingsFile)
  const status = (): BackupStatus => {
    const s = readSettings()
    const folder = s.backupFolder ?? null
    const folderHasBackup = !!folder && existsSync(join(folder, DEFAULT_BACKUP_FILE))
    return {
      recording: d.recording(),
      folder,
      folderHasBackup,
      includeAudio: s.backupIncludeAudio !== false,
      updateExisting: s.backupUpdateExisting === true,
    }
  }

  /** Exports straight into the user-configured Backup folder (used by one-click UI export and MCP export_backup). */
  async function exportToFolder(o: { includeAudio?: boolean; filename?: string } = {}): Promise<FolderExportResult> {
    const name = safeBackupFilename(o.filename)
    if (!name) return { ok: false, error: 'bad-name' }
    const s = readSettings()
    const folder = s.backupFolder
    if (!folder || !existsSync(folder)) return { ok: false, error: 'no-folder' }
    if (d.recording()) return { ok: false, error: 'recording' }
    const unsaved = d.beforeExport()
    if (unsaved) return { ok: false, error: 'unsaved', meetingId: unsaved }
    const includeAudio = typeof o.includeAudio === 'boolean' ? o.includeAudio : s.backupIncludeAudio !== false
    const out = join(folder, name)
    const createdAt = Date.now()
    try {
      const r = await exportBackup({
        db: d.db, meetingsDir: d.meetingsDir, out, appVersion: app.getVersion(), now: createdAt,
        showRecordingPill: d.getRecordingPill(), includeAudio, preferences: d.getPreferences?.(),
      })
      last = out
      let bytes = 0
      try { bytes = statSync(out).size } catch { /* stat best-effort */ }
      return { ok: true, path: out, meetings: r.meetings, includeAudio, bytes, createdAt }
    } catch (e) {
      console.error('backup export to folder failed', e)
      return { ok: false, error: 'failed' }
    }
  }

  ipcMain.handle('backup:status', status)
  ipcMain.handle('backup:set-options', (_e, raw: unknown) => {
    if (raw && typeof raw === 'object') {
      const o = raw as { includeAudio?: unknown; updateExisting?: unknown }
      const patch: Partial<ReturnType<typeof loadSettings>> = {}
      if (typeof o.includeAudio === 'boolean') patch.backupIncludeAudio = o.includeAudio ? undefined : false
      if (typeof o.updateExisting === 'boolean') patch.backupUpdateExisting = o.updateExisting ? true : undefined
      if (Object.keys(patch).length) updateSettings(d.settingsFile, patch)
    }
    return status()
  })
  ipcMain.handle('backup:choose-folder', async () => {
    let folder = fakeFolder()
    if (!folder) {
      const opts = { title: t('Choose a backup folder'), buttonLabel: t('Choose'), defaultPath: readSettings().backupFolder, properties: ['openDirectory' as const, 'createDirectory' as const] }
      const win = d.window()
      const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
      if (!r.canceled && r.filePaths[0]) folder = r.filePaths[0]
    }
    if (folder) updateSettings(d.settingsFile, { backupFolder: folder })
    return status()
  })
  ipcMain.handle('backup:clear-folder', () => {
    updateSettings(d.settingsFile, { backupFolder: undefined })
    return status()
  })
  ipcMain.handle('backup:open-folder', async () => {
    const folder = readSettings().backupFolder
    if (folder && !isFake()) { const err = await shell.openPath(folder); if (err) console.warn('backup: could not open the folder', err) }
  })
  ipcMain.handle('backup:export', async (_e, raw: unknown) => {
    try {
      const o = raw && typeof raw === 'object' ? raw as { includeAudio?: unknown; toFolder?: unknown } : {}
      const includeAudio = typeof o.includeAudio === 'boolean' ? o.includeAudio : readSettings().backupIncludeAudio !== false
      if (o.toFolder === true) {
        const r = await exportToFolder({ includeAudio })
        return r.ok ? { ok: true, meetings: r.meetings } : r
      }
      let unsaved = d.beforeExport()
      if (unsaved) return { ok: false, error: 'unsaved', meetingId: unsaved }
      let path = fakePath()
      if (!path) {
        const defaultDir = readSettings().backupFolder || app.getPath('documents')
        const opts = { title: t('Export backup'), defaultPath: join(defaultDir, `Yogurt backup ${today()}.zip`), filters: [{ name: 'Zip', extensions: ['zip'] }] }
        const win = d.window()
        const r = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts)
        if (r.canceled || !r.filePath) return { ok: false, error: 'cancelled' }
        path = r.filePath
      }
      // A save panel is asynchronous; recheck before taking the database snapshot.
      if (d.recording()) return { ok: false, error: 'recording' }
      unsaved = d.beforeExport()
      if (unsaved) return { ok: false, error: 'unsaved', meetingId: unsaved }
      const r = await exportBackup({
        db: d.db, meetingsDir: d.meetingsDir, out: path, appVersion: app.getVersion(),
        showRecordingPill: d.getRecordingPill(), includeAudio, preferences: d.getPreferences?.(),
      })
      last = path
      return { ok: true, meetings: r.meetings }
    } catch (e) {
      console.error('backup export failed', e)
      return { ok: false, error: 'failed' }
    }
  })
  ipcMain.handle('backup:import', async (_e, raw: unknown) => {
    try {
      // a recording writes into the database all the time: one thing at a time
      if (d.recording()) return { ok: false, error: 'recording' }
      const o = raw && typeof raw === 'object' ? raw as { updateExisting?: unknown; fromFolder?: unknown } : {}
      const s = readSettings()
      const updateExisting = typeof o.updateExisting === 'boolean' ? o.updateExisting : s.backupUpdateExisting === true
      let path: string | undefined
      if (o.fromFolder === true) {
        if (!s.backupFolder) return { ok: false, error: 'no-backup' }
        const candidate = join(s.backupFolder, DEFAULT_BACKUP_FILE)
        if (!existsSync(candidate)) return { ok: false, error: 'no-backup' }
        path = candidate
      } else {
        path = fakePath()
        if (!path) {
          const opts = { title: t('Import notes'), defaultPath: s.backupFolder || app.getPath('documents'), properties: ['openFile' as const], filters: [{ name: 'Zip', extensions: ['zip'] }] }
          const win = d.window()
          const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
          if (r.canceled || !r.filePaths[0]) return { ok: false, error: 'cancelled' }
          path = r.filePaths[0]
        }
      }
      if (d.recording()) return { ok: false, error: 'recording' }
      const r = await importBackup({ db: d.db, meetingsDir: d.meetingsDir, zip: path, updateExisting })
      if (r.ok && (r.added || r.updated || updateExisting)) {
        try { d.changed() } catch (e) { console.warn('backup imported; window refresh failed', e) }
      }
      if (r.ok) {
        d.setRecordingPill(r.showRecordingPill !== false)
        if (r.preferences) d.applyPreferences?.(r.preferences, updateExisting)
      }
      return r
    } catch (e) {
      console.error('backup import failed', e)
      return { ok: false, error: 'failed' }
    }
  })
  ipcMain.on('backup:show', () => { if (last && !isFake()) shell.showItemInFolder(last) })
  return { exportToFolder, status }
}
