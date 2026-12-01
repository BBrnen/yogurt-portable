import type { ComponentPropsWithRef } from 'react'
import { LevelBars } from './LevelBars'
import { Logo } from './Logo'
import { MicOff } from './Icons'
import { t } from '../../../shared/i18n'

type Props = ComponentPropsWithRef<'div'> & { time: string; expanded?: boolean; muted?: boolean; illustration?: boolean }

function StillMeter() {
  return <svg data-testid="widget-wave" width="15" height="16" aria-hidden="true" fill="var(--pill-accent)" opacity=".835">
    {[8, 10, 12, 10, 8].map((height, i) =>
      <rect key={i} x={i * (15 - 1.75) / 4} y={(16 - height) / 2} width="1.75" height={height} rx=".875" />)}
  </svg>
}

export function RecordingPill({ time, expanded, muted, illustration, className = '', children, ...props }: Props) {
  return <div aria-label={t('Recording')} {...props} data-open={expanded} data-illustration={illustration || undefined} className={`widget-pill ${className}`}>
    <div className="widget-details" aria-hidden="true">
      {expanded && <span className="widget-brand"><Logo size={18} className="text-white" /></span>}
      <div className="widget-readout" style={!expanded ? { paddingLeft: 2 } : undefined}>
        {illustration ? <StillMeter /> : <LevelBars testId="widget-wave" height={16} className="text-[var(--pill-accent)]" />}
        {!expanded && <Logo size={24} className="text-white" />}
        {expanded && <span data-testid="widget-time" className="widget-time">{time}</span>}
        {muted && !expanded && <span className="widget-mic-status">
          <span className="widget-mic-off" data-testid="widget-mic-off"><MicOff size={14} /></span>
        </span>}
      </div>
    </div>
    {children}
  </div>
}
