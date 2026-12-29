import { useEffect, useMemo, useState } from 'react'
import { LoaderCircle } from 'lucide-react'
import { Button } from '@/app/_components/ui/button'
import { ThisMacStandalone, useMacView } from '@/app/app/settings/this-mac-panel'
import type { MacBridge } from '@/lib/mac-view'
import { desktop, type Desktop, type MacOff } from '../../app/desktop'
import { useAgents } from '../../app/store'
import { toastError } from '../../ui'
import { isElectronDesktop } from './CloudAccess'

type Mac = NonNullable<Desktop['mac']>
const isOff = (view: unknown): view is MacOff => !!view && typeof view === 'object' && 'off' in view

/** What this workspace's agents may use on the owner's Mac. The app keeps it and asks before anything widens. */
export function ComputerCard() {
  const mac = desktop()?.mac
  if (mac) return <OnThisMac mac={mac}/>
  return <Say title="Let your agents use your Mac">{isElectronDesktop() ? 'This works on a Mac for now. Windows and Linux aren’t supported yet.'
    : 'Open this workspace in the Azaris app on your Mac to choose what your agents can use there.'}</Say>
}

const Say = ({ title, children }: { title: string; children: string }) => <div>
  <p className="text-[17px] font-semibold text-foreground">{title}</p>
  <p className="mt-1 max-w-prose text-[13px] leading-5 text-muted-foreground">{children}</p>
</div>

function OnThisMac({ mac }: { mac: Mac }) {
  const [off, setOff] = useState<MacOff | false | null>(null), [busy, setBusy] = useState(false)
  useEffect(() => {
    let current = true
    const quiet = mac.onChange(view => setOff(isOff(view) && view))
    mac.get().then(view => { if (current) setOff(isOff(view) && view) }).catch(() => { if (current) setOff({ off: true, reason: 'restart' }) })
    return () => { current = false; quiet() }
  }, [mac])
  async function turnOn() {
    setBusy(true)
    try {
      const view = await mac.turnOn()
      setOff(isOff(view) && view)
    } catch (error) { toastError('Couldn’t turn it on', error) }
    setBusy(false)
  }
  if (off === null) return <LoaderCircle className="size-4 animate-spin text-muted-foreground" aria-label="Loading"/>
  if (!off) return <Controls mac={mac}/>
  if (off.reason === 'connecting') return <Say title="Connecting to this Mac…">This takes a few seconds. If it doesn’t change, open this workspace again from the Azaris app.</Say>
  if (off.reason === 'restart') return <Say title="This Mac couldn’t be reached">Quit Azaris and open it again to let your agents use this Mac.</Say>
  return <div className="space-y-4">
    <Say title="Let your agents use this Mac">They can work with your files, apps, texts, screen, Terminal and Chrome. Everything starts off, and you choose what to turn on. They ask you before they change anything, until you allow something always.</Say>
    <Button disabled={busy} onClick={() => void turnOn()}>{busy && <LoaderCircle className="size-3.5 animate-spin"/>}Turn on</Button>
  </div>
}

function Controls({ mac }: { mac: Mac }) {
  const agents = useAgents()
  const bridge = useMemo<MacBridge>(() => ({ mac: { ...mac,
    get: async () => { const view = await mac.get(); return isOff(view) ? null : view },
    onChange: show => mac.onChange(view => { if (!isOff(view)) show(view) }),
    connect: async () => {}, // Cloud's
  } }), [mac])
  return <ThisMacStandalone bridge={bridge} mac={useMacView(bridge)} agents={agents}/>
}
