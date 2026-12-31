import { useState } from 'react'
import { Clock, Download, LaptopMinimal, LogOut, Mic, SlidersHorizontal, UserRound } from 'lucide-react'
import { SETTINGS_BUTTON } from '@/app/app/settings/ai-model-parts'
import { LinksPanel } from '@/app/app/settings/links-panel'
import { useSectionHash } from '@/app/app/settings/section-rail'
import { SettingsFrame, type SettingsPageSection } from '@/app/app/settings/settings-frame'
import { zoneParts } from '@/lib/zones'
import { post } from '../../api/client'
import { useUpdateChannel } from '../../app/desktop'
import { useOwner } from '../../app/owner'
import { useStore } from '../../app/store'
import { useVoice } from '../../app/voice/voice'
import { toastError } from '../../ui'
import { AccountCard } from './AccountCard'
import { AppUpdatesCard } from './AppUpdatesCard'
import { isElectronDesktop } from './CloudAccess'
import { CountCard } from './CountCard'
import { ComputerCard } from './ComputerCard'
import { OwnerName } from './OwnerName'
import { PreferencesCard } from './PreferencesCard'
import { TimeZoneCard } from './TimeZoneCard'
import { VoicesCard } from './VoicesCard'

// Both settings pages are the hosted product's (shared/app/app/settings).
// Each card here gives its panel this app's data.

const links = [
  { label: 'Community license', href: '/LICENSE.txt' },
  { label: 'Third-party notices', href: 'https://github.com/azaris-ai/azaris-community/blob/main/THIRD_PARTY_NOTICES.md' },
  { label: 'Honcho source and license', href: 'https://github.com/azaris-ai/azaris-community/tree/main/integrations/honcho' },
  { label: 'Azaris Cloud privacy policy', href: 'https://azaris.ai/privacy' }, { label: 'Azaris Cloud terms of service', href: 'https://azaris.ai/terms' },
  { label: 'Support', href: 'https://azaris.ai/support' },
]

/** Settings for the whole workspace. */
export default function SettingsScreen() {
  const owner = useOwner(), zone = owner?.timeZone
  const name = owner?.name.trim() || 'Account'
  const managed = useStore(s => s.mode === 'managed')
  const channel = useUpdateChannel()
  const voice = useVoice(), speaks = !!voice?.available
  const sections: SettingsPageSection<string>[] = [
    { id: 'time-zone', label: 'Time zone', icon: Clock, blurb: 'The clock your agents run routines on and tell you times by.',
      summary: zone === undefined ? null : zone ? { label: zoneParts(zone).city, missing: false } : { label: 'Not set', missing: true }, content: <TimeZoneCard/> },
    { id: 'preferences', label: 'Preferences', icon: SlidersHorizontal, content: <PreferencesCard speaks={speaks}/>,
      blurb: speaks ? 'Speak timing and the sidebar, saved in this browser.' : 'Notifications, replies and the sidebar, saved in this browser.' },
    ...voice && speaks ? [{ id: 'voices', label: 'Voices', icon: Mic, blurb: 'Your own ElevenLabs voices, for any of your agents.', content: <VoicesCard voice={voice}/> }] : [],
    ...managed ? [{ id: 'computer', label: 'Your computer', icon: LaptopMinimal, blurb: 'Your files, apps and screen on this Mac, for your agents.', content: <ComputerCard/>, lazy: true }] : [],
    ...channel ? [{ id: 'updates', label: 'App updates', icon: Download, blurb: 'Your version of the Azaris app, and which updates it gets.',
      summary: { label: channel.nightly ? 'Nightly' : 'Regular', missing: false }, content: <AppUpdatesCard channel={channel}/> }] : [],
    { id: 'account', label: 'Account', icon: UserRound, blurb: managed ? 'Your name, your Azaris account, the anonymous count, licenses and support.' : 'Licenses and support.',
      content: <div className="space-y-6">{managed && <OwnerName/>}{managed && <AccountCard/>}{managed && <CountCard/>}<LinksPanel title="Licenses and support" links={links}/></div> },
  ]
  const [section, setSection] = useSectionHash(sections.map(s => s.id), 'time-zone')
  return <div className="tw h-full"><SettingsFrame prefix="account" label="Settings sections" name={name} suffix=", account settings" status="On this computer"
    actions={managed && !isElectronDesktop() && <SignOut/>} sections={sections} section={section} onSection={setSection}
    avatar={<span className="flex h-14 w-14 shrink-0 items-center justify-center rounded-full bg-muted text-xl font-semibold text-muted-foreground ring-1 ring-border" aria-hidden>{[...name][0].toUpperCase()}</span>}/></div>
}

/** The desktop app signs its own window in, so only a browser has this. */
function SignOut() {
  const [busy, setBusy] = useState(false)
  async function leave() {
    setBusy(true)
    try {
      await post('/api/session', { signOut: true })
      window.location.assign('/')
    } catch (error) {
      toastError('Couldn’t sign out', error)
      setBusy(false)
    }
  }
  return <button type="button" className={SETTINGS_BUTTON + ' self-start @xl:self-auto'} disabled={busy} onClick={() => void leave()}><LogOut className="size-3.5"/>Sign out</button>
}
