import { useState } from 'react'
import { Loader2, Package } from 'lucide-react'
import { desktop, useDesktopUpdate } from '../app/desktop'

/** In the Azaris app: a new version is on its way, or ready to restart into. */
export function UpdatePill({ compact }: { compact?: boolean }) {
  const update = useDesktopUpdate()
  const [busy, setBusy] = useState(false)
  if (update.kind === 'none') return null
  const ready = update.kind === 'ready'
  const label = ready ? 'Update Available' : 'Downloading update' + (update.percent === null ? '…' : ` · ${update.percent}%`)
  async function install() {
    setBusy(true)
    try { await desktop()?.updates.install() } catch { /* The app says why. */ } finally { setBusy(false) }
  }
  return <button type="button" className={'fr-update' + (ready ? ' fr-update-ready' : '') + (compact ? ' fr-update-compact' : '')}
    disabled={!ready || busy} onClick={() => void install()}
    title={ready ? `Version ${update.version} is ready: click to restart and update` : `Downloading version ${update.version}`}
    aria-label={ready ? `${label}: version ${update.version}. Restart to update` : label}>
    {ready && !busy ? <Package size={16}/> : <Loader2 size={16} className="fr-spin"/>}
    {!compact && <span className="fr-cut">{label}</span>}
  </button>
}
