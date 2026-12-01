import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { dialog } from 'electron'
import { exportBackup, importBackup } from '../src/main/backup'
import { DEFAULT_BACKUP_FILE, hookBackup } from '../src/main/backupIpc'

const handlers = new Map<string, (_e?: unknown, arg?: unknown) => Promise<unknown>>()
vi.mock('electron', () => ({
  app: { getPath: () => '/docs', getVersion: () => '1.0.0' },
  ipcMain: { handle: (channel: string, handler: (_e?: unknown, arg?: unknown) => Promise<unknown>) => handlers.set(channel, handler), on: () => {} },
  dialog: {
    showSaveDialog: vi.fn(async () => ({ canceled: false, filePath: '/docs/backup.zip' })),
    showOpenDialog: vi.fn(async () => ({ canceled: false, filePaths: ['/docs/backup.zip'] })),
  },
  shell: { showItemInFolder: vi.fn(), openPath: vi.fn(async () => '') },
}))
vi.mock('../src/main/backup', () => ({
  exportBackup: vi.fn(async () => ({ meetings: 2 })),
  importBackup: vi.fn(async () => ({ ok: true, added: 2, skipped: 0 })),
}))
const changed = vi.fn(), setRecordingPill = vi.fn(), applyPreferences = vi.fn()
const beforeExport = vi.fn<() => string | undefined>(() => undefined)
let recording = false
let root = ''
let backupApi: ReturnType<typeof hookBackup>
beforeEach(() => {
  vi.resetAllMocks(); handlers.clear(); recording = false
  root = mkdtempSync(join(tmpdir(), 'yogurt-backup-ipc-'))
  backupApi = hookBackup({ db: {} as never, meetingsDir: '/meetings', settingsFile: join(root, 'settings.json'), window: () => undefined, recording: () => recording, getRecordingPill: () => false, setRecordingPill, applyPreferences, changed, beforeExport })
})
afterEach(() => { if (root) rmSync(root, { recursive: true, force: true }) })
const call = (channel: string, arg?: unknown) => handlers.get(channel)!(undefined, arg)

describe('backup IPC results', () => {
  it('refuses a stale snapshot while a retained note is unsaved, before opening or replacing any file', async () => {
    beforeExport.mockReturnValueOnce('note-with-unsaved-text')
    expect(await call('backup:export')).toEqual({ ok: false, error: 'unsaved', meetingId: 'note-with-unsaved-text' })
    expect(dialog.showSaveDialog).not.toHaveBeenCalled()
    expect(exportBackup).not.toHaveBeenCalled()
  })
  it('checks retained text again after the save dialog returns', async () => {
    beforeExport.mockReturnValueOnce(undefined).mockReturnValueOnce('new-unsaved-text')
    expect(await call('backup:export')).toEqual({ ok: false, error: 'unsaved', meetingId: 'new-unsaved-text' })
    expect(exportBackup).not.toHaveBeenCalled()
  })
  it('returns normal export and import results, and refreshes the meeting list after import', async () => {
    expect(await call('backup:export')).toEqual({ ok: true, meetings: 2 })
    expect(await call('backup:import')).toEqual({ ok: true, added: 2, skipped: 0 })
    expect(changed).toHaveBeenCalledOnce()
    expect(exportBackup).toHaveBeenCalledWith(expect.objectContaining({ showRecordingPill: false }))
    expect(setRecordingPill).toHaveBeenCalledExactlyOnceWith(true) // older backup
  })
  it('restores the pill choice even when every meeting already exists', async () => {
    vi.mocked(importBackup).mockResolvedValueOnce({ ok: true, added: 0, skipped: 2, showRecordingPill: false })
    await call('backup:import')
    expect(setRecordingPill).toHaveBeenCalledExactlyOnceWith(false)
    expect(changed).not.toHaveBeenCalled()
  })
  it('refreshes committed notes even if restoring the preference fails and the import must be retried', async () => {
    setRecordingPill.mockImplementationOnce(() => { throw new Error('settings unavailable') })
    expect(await call('backup:import')).toEqual({ ok: false, error: 'failed' })
    expect(changed).toHaveBeenCalledOnce()
  })
  it('turns dialog rejection into a visible failure result', async () => {
    vi.mocked(dialog.showSaveDialog).mockRejectedValueOnce(new Error('dialog failed'))
    vi.mocked(dialog.showOpenDialog).mockRejectedValueOnce(new Error('dialog failed'))
    expect(await call('backup:export')).toEqual({ ok: false, error: 'failed' })
    expect(await call('backup:import')).toEqual({ ok: false, error: 'failed' })
    expect(exportBackup).not.toHaveBeenCalled()
    expect(importBackup).not.toHaveBeenCalled()
  })
  it('returns failure for an unexpected import rejection without notifying success', async () => {
    vi.mocked(importBackup).mockRejectedValueOnce(new Error('cannot prepare import'))
    expect(await call('backup:import')).toEqual({ ok: false, error: 'failed' })
    expect(changed).not.toHaveBeenCalled()
    expect(setRecordingPill).not.toHaveBeenCalled()
  })
  it('preserves a committed import result if notifying a closed window fails', async () => {
    changed.mockImplementationOnce(() => { throw new Error('window closed') })
    expect(await call('backup:import')).toEqual({ ok: true, added: 2, skipped: 0 })
  })
  it('checks again for recording after the file dialog closes', async () => {
    vi.mocked(dialog.showOpenDialog).mockImplementationOnce(async () => {
      recording = true
      return { canceled: false, filePaths: ['/docs/backup.zip'] }
    })
    expect(await call('backup:import')).toEqual({ ok: false, error: 'recording' })
    expect(importBackup).not.toHaveBeenCalled()
  })
  it('persists backup folder and options, supports folder export/import and MCP exportToFolder', async () => {
    expect(await call('backup:status')).toEqual({ recording: false, folder: null, folderHasBackup: false, includeAudio: true, updateExisting: false })
    expect(await backupApi.exportToFolder()).toEqual({ ok: false, error: 'no-folder' })

    const folder = mkdtempSync(join(root, 'shared-'))
    vi.mocked(dialog.showOpenDialog).mockResolvedValueOnce({ canceled: false, filePaths: [folder] })
    expect(await call('backup:choose-folder')).toEqual({ recording: false, folder, folderHasBackup: false, includeAudio: true, updateExisting: false })
    expect(await call('backup:set-options', { includeAudio: false, updateExisting: true })).toEqual({ recording: false, folder, folderHasBackup: false, includeAudio: false, updateExisting: true })

    vi.mocked(exportBackup).mockImplementationOnce(async (o) => { writeFileSync(o.out, 'zip-bytes'); return { meetings: 3 } })
    const exported = await backupApi.exportToFolder()
    expect(exported).toMatchObject({ ok: true, path: join(folder, DEFAULT_BACKUP_FILE), meetings: 3, includeAudio: false, bytes: 9 })
    expect(await call('backup:status')).toMatchObject({ folder, folderHasBackup: true, includeAudio: false, updateExisting: true })

    vi.mocked(importBackup).mockResolvedValueOnce({ ok: true, added: 1, updated: 2, skipped: 0, preferences: { myName: 'Alex' } })
    expect(await call('backup:import', { fromFolder: true })).toMatchObject({ ok: true, added: 1, updated: 2, skipped: 0 })
    expect(importBackup).toHaveBeenCalledWith(expect.objectContaining({ zip: join(folder, DEFAULT_BACKUP_FILE), updateExisting: true }))
    expect(applyPreferences).toHaveBeenCalledWith({ myName: 'Alex' }, true)
    expect(changed).toHaveBeenCalledOnce()

    expect(await backupApi.exportToFolder({ filename: '../escape.zip' })).toEqual({ ok: false, error: 'bad-name' })
    expect(await call('backup:clear-folder')).toEqual({ recording: false, folder: null, folderHasBackup: false, includeAudio: false, updateExisting: true })
    expect(await call('backup:import', { fromFolder: true })).toEqual({ ok: false, error: 'no-backup' })
  })
})
