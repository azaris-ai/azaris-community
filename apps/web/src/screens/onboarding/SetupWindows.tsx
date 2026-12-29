import { useEffect, useState } from 'react'
import { ChannelsWindow, ToolsWindow } from '@/app/_components/onboarding/setup-windows'
import { useCurrentAgent } from '@/app/_hooks/app-context'
import { useOverlay } from '../../app/overlays'
import { useAgent, useStatus, useStore } from '../../app/store'
import { dots, useWindowStep } from './firstRun'

/** Two windows, once each, when the first agent is up: where to text it, and
 * what it may use. Both stay one click away in the app afterwards. */
export function SetupWindows() {
  const [step, go] = useWindowStep()
  const { id } = useAgent()
  const { agent } = useCurrentAgent()
  const connected = !!useStatus()?.connected
  const offline = useStore(s => s.onDevice)
  // Connecting something restarts the agent. The window stays through that.
  const [up, setUp] = useState(connected)
  useEffect(() => { if (connected) setUp(true) }, [connected])
  const covered = !!useOverlay()
  const [on, setOn] = useState(false)
  // A search for something that is in the other window goes there with it.
  const [query, setQuery] = useState<string>()
  if (!step || !agent || !up || covered || id !== 'default' || offline) return null

  const show = (next: 'channels' | 'tools' | 'done', find?: string) => { setOn(false); setQuery(find); go(next) }
  const rest = { agent, connected: on, onConnected: setOn, initialQuery: query, step: dots.indexOf(step), steps: dots.length }
  return <div className="tw" key={step}>{step === 'channels' ? <ChannelsWindow {...rest} onNext={() => show('tools')}/>
    : <ToolsWindow {...rest} last onNext={() => show('done')} onOtherKind={find => show('channels', find)}/>}</div>
}
