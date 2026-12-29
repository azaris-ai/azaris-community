import { useEffect } from 'react'
import { QueryClientProvider, useQuery } from '@tanstack/react-query'
import { AgentFilesPage } from '@/app/app/files/agent-files-page'
import { filesTreeOptions } from '@/lib/queries/files'
import type { Agent } from '../../api/types'
import { queryClient } from '../../app/queryClient'
import { onLive, useAgent, useAgents, useStore } from '../../app/store'
import type { FileSection } from './api'
import { CopyToCloud } from './CopyToCloud'
import { ImportHermes } from './ImportHermes'
import './import.css'

// The page is the hosted product's (shared/). host/lib/agent-files.ts gives it
// this app's files.

export default function FilesScreen({ start }: { start?: FileSection }) {
  const agent = useAgent()
  return <QueryClientProvider client={queryClient}><Files key={agent.id} agent={agent} start={start}/></QueryClientProvider>
}

/** The list, and any file that is open. */
const readAgain = (agent: string) => ['files', 'file', 'revisions'].forEach(kind => void queryClient.invalidateQueries({ queryKey: ['agent', agent, kind] }))

function Files({ agent, start }: { agent: Agent; start?: FileSection }) {
  const { id, name } = agent
  const mode = useStore(s => s.mode), agents = useAgents()
  const { data } = useQuery({ ...filesTreeOptions(id), enabled: mode !== 'external' })
  // The agent writes to its own files while it works.
  useEffect(() => onLive(event => { if (event.type === 'ready' || (event.type === 'memory' && event.agent === id)) readAgain(id) }), [id])
  return <div className="tw h-full min-h-0">
    <AgentFilesPage agentId={id} agentName={name} hasOtherAgents={agents.length > 1} live={!!data?.machine} start={start}
      tools={mode === 'managed' && data && <><CopyToCloud agent={agent}/><ImportHermes agent={agent} onImported={() => readAgain(id)}/></>}
      notice={mode === 'external' && `${name}’s files live on the machine that runs your Hermes gateway. Edit them there.`}/>
  </div>
}
