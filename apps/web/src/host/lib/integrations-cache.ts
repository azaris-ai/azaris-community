import { useEffect, useState } from 'react'
import { get } from '../../api/client'
import { onLive } from '../../app/store'
import { appNamed } from './tile-logo'

/** Here each Google app is an account of its own. */
export const isGoogleWorkspaceRecord = (_record: unknown) => false

/** Whether the app a button names is connected already. */
export function useCardConnected(agent?: string, card?: string) {
  const [connected, setConnected] = useState(false)
  useEffect(() => {
    if (!card || !agent) return
    let gone = false
    const id = appNamed(card)?.id ?? card
    const look = () => void get<{ apps?: { app: string; on: boolean }[] }>('/api/agent/apps', { agent })
      .then(({ apps }) => { if (!gone) setConnected(!!apps?.some(a => a.app === id && a.on)) }).catch(() => {})
    look()
    const stop = onLive(event => { if (event.type === 'apps') look() })
    return () => { gone = true; stop() }
  }, [agent, card])
  return connected
}
