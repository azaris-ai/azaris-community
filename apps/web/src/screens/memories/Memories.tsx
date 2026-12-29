import { useEffect } from 'react'
import { QueryClientProvider, useMutation } from '@tanstack/react-query'
import { ConclusionList, foldedFactCount, useLearned } from '@/app/app/memories/fact-list'
import { MemoriesScreen } from '@/app/app/memories/memories-screen'
import { Switch } from '@/app/app/settings/this-mac-panel'
import { forgetAllLearned, setLearning, type AgentLearned } from '@/lib/memory-api'
import { queryKeys } from '@/lib/query-keys'
import type { Agent } from '../../api/types'
import { useClock } from '../../app/clock'
import { queryClient } from '../../app/queryClient'
import { onLive, useStore } from '../../app/store'

type Props = { agent: Pick<Agent, 'id' | 'name'> }

/** The hosted product's page (shared/). host/lib/memory-api.ts gives it this
 * app's memories. What was learned from the chats sits beside the notebook. */
export const Memories = ({ agent }: Props) =>
  <QueryClientProvider client={queryClient}><div className="tw h-full min-h-0"><Page agent={agent}/></div></QueryClientProvider>

const readAgain = (agent: string) => [queryKeys.learningEvents, queryKeys.memories, queryKeys.learned]
  .forEach(key => void queryClient.invalidateQueries({ queryKey: key(agent) }))

function Page({ agent: { id, name } }: Props) {
  const external = useStore(s => s.mode) === 'external'
  const { state: learned, loaded, remove } = useLearned(external ? null : id)
  const state = learned as AgentLearned | null
  useClock()
  useEffect(() => onLive(event => {
    if (event.type === 'ready' || (event.agent === id && (event.type === 'memory' || (event.type === 'chat' && !event.running)))) readAgain(id)
  }), [id])
  const words = state?.everyone ? everyones(name) : onesOwn(name)
  return <MemoriesScreen agentId={id} name={name} factsLoading={!external && !loaded}
    notice={external ? `${name}’s memories live on the machine that runs your Hermes gateway.` : undefined}
    facts={state && {
      ...words, count: foldedFactCount(state),
      body: <>
        {state.everyone && <Learning agent={id} on={!state.off}/>}
        <ConclusionList state={{ ...state, conclusions: state.conclusions.map(c => ({ ...c, agent_name: name })) }} showScope={!!state.everyone}
          searchLabel={words.search} onRemove={remove} emptyText={state.off ? 'Nothing new is kept while learning is off.' : words.empty}
          removeAll={{ question: words.forget, onRemove: async () => {
            await forgetAllLearned(id)
            await queryClient.invalidateQueries({ queryKey: queryKeys.learned(id) })
          } }}/>
      </>,
    }}/>
}

/** Live: one memory for all the agents, read with the agent's own AI model. */
const everyones = (name: string) => ({
  title: 'What your agents know', subtitle: 'Shared with all your agents', tabs: { notebook: name, facts: 'All agents' },
  tip: `Your agents’ AI models read your private conversations with them and keep what lasts: preferences, constraints, decisions you’ve made. Every agent acts on it without being told again. What you tell ${name} about itself stays with ${name}. The list is kept on this computer, and what matters for a message goes to that agent’s AI. Forget one here and none of them uses it again. Your chats stay.`,
  step: { title: 'Your agents learn what lasts', body: 'An AI model reads those conversations and keeps only durable conclusions about you, in one list all your agents share.' },
  search: 'Search what your agents know', forget: 'Forget everything your agents know about you? Their notes and your chats stay.',
  empty: 'Nothing yet. About ten minutes after you talk, your agents keep what’s worth keeping: a preference, a constraint, a decision you’ve made.',
})

/** Local: each agent has its own, made by the model on this computer. */
const onesOwn = (name: string) => ({
  title: `What ${name} learned`, subtitle: `From your conversations. Only ${name} uses it.`, tabs: { notebook: 'Notes', facts: 'Learned' },
  tip: `${name} reads your conversations and keeps what lasts: preferences, constraints, decisions you’ve made. It acts on them without being told again. They never leave this computer. Forget one here and it’s gone.`,
  step: { title: 'It learns what lasts', body: `Your computer reads those conversations and keeps only durable conclusions about you, for ${name} to use.` },
  search: `Search what ${name} learned`, forget: `Forget everything ${name} learned? Your notes and chats stay.`,
  empty: `Nothing yet. ${name} records something when it’s worth keeping: a preference, a constraint, a decision you’ve made. Have a conversation and check back.`,
})

function Learning({ agent, on }: { agent: string; on: boolean }) {
  const change = useMutation({
    mutationFn: (next: boolean) => setLearning(agent, next),
    onSettled: () => queryClient.invalidateQueries({ queryKey: queryKeys.learned(agent) }),
  })
  const shown = change.isPending ? change.variables : on
  return <div className="mb-3 flex shrink-0 items-start justify-between gap-4 rounded-lg border border-border bg-card/40 px-3 py-2.5">
    <div className="min-w-0">
      <p className="text-[13px] font-medium text-foreground">Learn from my chats</p>
      <p className="mt-0.5 text-[12px] leading-snug text-muted-foreground">
        {shown ? 'Your agents read your private chats with them and remember what lasts.' : 'Your agents learn nothing new and don’t use what’s below.'}
      </p>
      {change.isError && <p role="alert" className="mt-1 text-[12px] text-red-300">{change.error.message}</p>}
    </div>
    <Switch label="Learn from my chats" on={shown} disabled={change.isPending} onChange={next => change.mutate(next)}/>
  </div>
}
