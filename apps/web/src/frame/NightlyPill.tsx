import { Moon } from 'lucide-react'
import { useUpdateChannel } from '../app/desktop'
import { navigate, pagePath } from '../app/router'

/** In the Azaris app: this copy gets nightly updates. Opens their switch. */
export function NightlyPill({ compact }: { compact?: boolean }) {
  const channel = useUpdateChannel()
  if (!channel?.nightly) return null
  const label = 'Nightly ' + channel.version
  return <button type="button" className={'fr-nightly' + (compact ? ' fr-nightly-compact' : '')} title={label + ': open app updates'}
    aria-label={label + '. Open app updates'} onClick={() => navigate(pagePath('settings', '') + '#updates')}>
    <Moon size={compact ? 16 : 13}/>{!compact && <span className="fr-cut">{label}</span>}
  </button>
}
