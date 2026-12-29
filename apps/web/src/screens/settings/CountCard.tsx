import { useState } from 'react'
import { SettingRow, SettingSwitch } from '@/app/app/settings/setting-row'
import { SettingsSection } from '@/app/app/settings/section'
import { turnCount, useCount } from '../../app/count'
import { toastError } from '../../ui'

/** The daily count: what it is, all it sends, and its switch. */
export function CountCard() {
  const count = useCount()
  const [busy, setBusy] = useState(false)
  if (!count?.available) return null
  async function flip() {
    setBusy(true)
    try { await turnCount(!count!.on) } catch (error) { toastError('Couldn’t save', error) }
    setBusy(false)
  }
  return <SettingsSection title="Anonymous count">
    <SettingRow title="Count this workspace" text={<>
      <p>Once a day, Azaris tells us that a workspace is in use, so we know how many there are.</p>
      <p className="mt-2">It sends the Azaris version, whether this is a Mac, Windows or Linux computer, whether you use the desktop app, and whether it’s the first message this week, this month or ever. It has no ID and never includes your name, chats, files or keys.</p>
      {count.never && <p className="mt-2">It’s off because DO_NOT_TRACK is set on this computer.</p>}
    </>}><SettingSwitch label="Count this workspace" on={count.on} disabled={busy || count.never} onToggle={() => void flip()}/></SettingRow>
  </SettingsSection>
}
