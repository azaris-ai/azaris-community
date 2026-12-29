import { useEffect, useState } from 'react'
import { AppAccessRow, AppsPanel } from '@/app/app/settings/agent/apps-panel'
import type { Agent } from '../../api/types'
import { get, post } from '../../api/client'
import { openOverlay, useOverlay } from '../../app/overlays'
import { onLive, useAgents, useStore } from '../../app/store'
import { IntegrationIcon } from '../../IntegrationIcon'
import { featuredIntegrations } from '../integrations/featuredIntegrations'
import { reason } from './ConnectDialogs'

type App = { id: string; app: string; name: string; account?: string; on: boolean }

/** The agent's apps, read again when one is connected or switched
 * anywhere, and when a window that can connect one closes. */
export function useApps(agent: string, managed: boolean) {
  const [apps, setApps] = useState<App[]>()
  const [error, setError] = useState('')
  const [round, again] = useState(0)
  const open = !!useOverlay()
  useEffect(() => onLive(event => { if (event.type === 'apps' || (event.type === 'agent' && event.agent === agent && !event.deleted)) again(n => n + 1) }), [agent])
  useEffect(() => {
    if (!managed) return
    const controller = new AbortController()
    get<{ apps: App[] }>('/api/agent/apps', { agent, signal: controller.signal }).then(data => { setApps(data.apps); setError('') },
      e => { if (!controller.signal.aborted) setError(reason(e)) })
    return () => controller.abort()
  }, [agent, managed, open, round])
  return { apps, setApps, error }
}

/** Which connected apps this agent may use. */
export function AppsCard({ agent, access: { apps, setApps, error } }: { agent: Agent; access: ReturnType<typeof useApps> }) {
  const { id, name } = agent
  const others = useAgents().filter(a => a.id !== id).map(a => a.name)
  const live = useStore(s => s.mode === 'managed' && !s.onDevice)
  const list = apps && [...apps].sort((a, b) => a.name.localeCompare(b.name) || (a.account ?? '').localeCompare(b.account ?? ''))
  return <AppsPanel agentName={name} intro={`The apps connected to ${name}. It can only use the ones switched on.`} emptyText={`Connect one, and ${name} can use it from the next message.`}
    on={list?.filter(a => a.on).length ?? 0} count={list?.length} error={error} housemates={others} onConnect={() => openOverlay({ kind: 'plugins' })}>
    {list?.map(app => <AppRow key={app.id} app={app} agent={agent} live={live} onSaved={setApps}/>)}
  </AppsPanel>
}

function AppRow({ app, agent, live, onSaved }: { app: App; agent: Agent; live: boolean; onSaved: (apps: App[]) => void }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function change(on: boolean) {
    setBusy(true)
    setError('')
    try {
      onSaved((await post<{ apps: App[] }>('/api/agent/apps', { id: app.id, on }, { agent: agent.id })).apps)
      return true
    } catch (e) {
      setError(reason(e))
      return false
    } finally { setBusy(false) }
  }
  const tile = featuredIntegrations.find(t => t.id === app.app)
  return <AppAccessRow name={app.name} account={app.account} agentName={agent.name} on={app.on} disabled={busy} error={error} onChange={change}
    icon={<span className="flex size-9 items-center justify-center [&>img]:size-9 [&>img]:rounded-[10px] [&>img]:object-contain"><IntegrationIcon id={tile?.icon ?? app.app} live={live}/></span>}/>
}
