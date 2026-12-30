import { useState } from 'react'
import { AppUpdatesPanel } from '@/app/app/settings/app-updates-panel'
import { desktop, type UpdateChannel } from '../../app/desktop'
import { toastError } from '../../ui'

/** The panel for this copy of the Azaris app. The app tells the page when the switch changes. */
export function AppUpdatesCard({ channel }: { channel: UpdateChannel }) {
  const [busy, setBusy] = useState(false)
  async function flip() {
    setBusy(true)
    try { await desktop()?.updates.setNightly?.(!channel.nightly) } catch (error) { toastError('Couldn’t change updates', error) }
    setBusy(false)
  }
  return <AppUpdatesPanel {...channel} busy={busy} onToggle={() => void flip()}/>
}
