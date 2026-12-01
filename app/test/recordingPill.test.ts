import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { RecordingPill } from '../src/renderer/src/components/RecordingPill'
import { MARK, MARK_FIT } from '../src/shared/logo'

it.each([false, true])('keeps elapsed time only in the opened card (expanded %s)', expanded => {
  const html = renderToStaticMarkup(createElement(RecordingPill, { time: '1:02:03', expanded, muted: true }, createElement('p', { role: 'status' }, 'Microphone unavailable')))
  expect(html).toContain(`d="${MARK}"`)
  expect(html).toContain(`transform="${MARK_FIT}"`)
  expect(html.match(/data-testid="logo"/g)).toHaveLength(1)
  expect(html.includes('widget-time')).toBe(expanded)
  expect(html.includes('1:02:03')).toBe(expanded)
  if (!expanded) {
    expect(html.indexOf('data-testid="widget-wave"')).toBeLessThan(html.indexOf('data-testid="logo"'))
    expect(html).toContain('padding-left:2px')
  } else expect(html).not.toContain('padding-left')
  expect(html).toContain('aria-label="Recording"')
  expect(html.includes('widget-mic-off')).toBe(!expanded)
  expect(html.includes('widget-brand')).toBe(expanded)
  expect(html).toContain('non-scaling-stroke')
  expect(html).toContain('<p role="status">Microphone unavailable</p>')
})

it('retains the caller interactions and accessible name', () => {
  const html = renderToStaticMarkup(createElement(RecordingPill, { time: '1:02:03', role: 'button', tabIndex: 0, 'aria-label': 'Recording review' }, createElement('button', null, 'Stop recording')))
  expect(html).not.toContain('1:02:03')
  expect(html).toContain('data-testid="logo"')
  expect(html).toContain('role="button"')
  expect(html).toContain('tabindex="0"')
  expect(html).toContain('aria-label="Recording review"')
  expect(html).toContain('<button>Stop recording</button>')
})
