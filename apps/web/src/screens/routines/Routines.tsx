import { useEffect } from 'react'
import { QueryClientProvider } from '@tanstack/react-query'
import { RoutinesScreen } from '@/app/app/cron/routines-screen'
import { queryKeys } from '@/lib/query-keys'
import { useClock } from '../../app/clock'
import { openChat, startChat } from '../../app/openChat'
import { queryClient } from '../../app/queryClient'
import { onLive, useStore } from '../../app/store'

type Props = { agent: string; name: string; setupNeeded: boolean; onSetup: () => void; marked?: string }

const readAgain = (agent: string) => [queryKeys.crons, queryKeys.routines, queryKeys.cronUsage]
  .forEach(key => void queryClient.invalidateQueries({ queryKey: key(agent) }))

/** The hosted product's page (shared/). host/lib/routines-api.ts gives it this
 * app's routines. A run opens as its chat. */
export function Routines({ agent, name, setupNeeded, onSetup, marked }: Props) {
  const job = useStore(s => s.agents.find(a => a.id === agent)?.job)
  useClock()
  useEffect(() => {
    const look = () => { if (!document.hidden) readAgain(agent) }
    const stop = onLive(event => { if (event.type === 'ready' || (event.agent === agent && event.type === 'routine')) readAgain(agent) })
    const timer = setInterval(look, 30_000)
    document.addEventListener('visibilitychange', look)
    return () => { stop(); clearInterval(timer); document.removeEventListener('visibilitychange', look) }
  }, [agent])
  return <QueryClientProvider client={queryClient}><div className="tw h-full min-h-0">
    <RoutinesScreen key={agent} agentId={agent} agentName={name} description={job} highlightJob={marked}
      notice={setupNeeded ? { text: 'Connect a model to schedule work for this agent.', action: { label: 'Set up model', onClick: onSetup } } : undefined}
      onAskInChat={text => startChat(agent, text)} onOpenRun={(_, run) => openChat(agent, run.id)}/>
  </div></QueryClientProvider>
}
