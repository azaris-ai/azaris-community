import { useState } from 'react'
import { AppUpdatesPanel } from '@/app/app/settings/app-updates-panel'
import { desktop, useDesktopUpdate, type UpdateChannel } from '../../app/desktop'
import { toastError } from '../../ui'

/** The panel for this copy of the Azaris app. The app tells the page when the switch changes. */
export function AppUpdatesCard({ channel }: { channel: UpdateChannel }) {
  const [busy, setBusy] = useState(false)
  const update = useDesktopUpdate()
  async function flip() {
    setBusy(true)
    try { await desktop()?.updates.setNightly?.(!channel.nightly) } catch (error) { toastError('Couldn’t change updates', error) }
    setBusy(false)
  }
  async function install() {
    setBusy(true)
    try { await desktop()?.updates.install() } catch { /* The app says why. */ }
    setBusy(false)
  }
  return <AppUpdatesPanel {...channel} update={update.kind === 'none' ? null : update} onInstall={() => void install()} busy={busy} onToggle={() => void flip()}/>
}
