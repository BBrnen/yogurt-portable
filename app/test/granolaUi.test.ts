import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { GranolaArt } from '../src/renderer/src/components/OnboardingArt'
import { sectionFor } from '../src/renderer/src/settingsSections'
import type { GranolaStatus } from '../src/shared/granola'

const base: GranolaStatus = { source: 'connect', connected: true, hasKey: false, phase: 'importing', notice: null, cancelled: false, retryAt: null, available: null, result: null, recent: [], error: null }
const render = (status?: GranolaStatus) => renderToStaticMarkup(createElement(GranolaArt, { status }))

describe('the import meetings card', () => {
  it('shows the same card before any meetings arrive', () => {
    expect(render()).toContain('Imported meetings will appear here.')
    expect(render()).toContain('Your meetings')
  })
  it('counts processed meetings including duplicates and failures', () => {
    const html = render({ ...base, result: { total: 25, added: 11, skipped: 2, failures: [{ title: 'Example', reason: 'Unavailable' }] }, recent: [{ id: 'sample', title: 'Planning' }] })
    expect(html).toContain('14 of 25')
    expect(html).not.toContain('Added 11')
    expect(html).toContain('Planning')
  })
  it('reports only meetings actually added after the import finishes', () => {
    const html = render({ ...base, phase: 'idle', result: { total: 3, added: 1, skipped: 2, failures: [] } })
    expect(html).toContain('Added 1 meeting</span>')
    expect(html).not.toContain('3 of 3')
  })
  it('keeps the import deep link in Storage & backup', () => {
    expect(sectionFor('import')).toBe('storage')
  })
})
