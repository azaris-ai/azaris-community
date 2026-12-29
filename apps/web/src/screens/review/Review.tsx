import { useEffect } from 'react'
import { QueryClientProvider } from '@tanstack/react-query'
import { ReviewEmpty, ReviewScreen } from '@/app/app/review/review-screen'
import { queryKeys } from '@/lib/query-keys'
import { useClock } from '../../app/clock'
import { openChat, startChat } from '../../app/openChat'
import { queryClient } from '../../app/queryClient'
import { onLive, useStatus } from '../../app/store'

/** The hosted product's page (shared/). host/lib/review-api.ts gives it this
 * app's drafts. */
export function Review({ agent, name }: { agent: string; name: string }) {
  const managed = useStatus()?.managed
  useClock()
  useEffect(() => onLive(event => {
    if (event.type === 'review' && event.agent === agent) void queryClient.invalidateQueries({ queryKey: queryKeys.reviewAll(agent) })
  }), [agent])
  return <QueryClientProvider client={queryClient}><div className="tw h-full min-h-0">
    <ReviewScreen agentId={agent} onOpenChat={chat => openChat(agent, chat)} empty={managed === false
      ? <ReviewEmpty title="Nothing to review yet." body="Drafts come from agents that Azaris runs, in Live or Local."/>
      : <ReviewEmpty title="Nothing to review yet."
        body={`Ask ${name} to leave a draft for you before it sends anything: an email, a message or a post. Drafts land here for you to send, revise or skip.`}>
        <button type="button" onClick={() => startChat(agent)}
          className="mt-1 rounded-lg border border-primary/40 bg-primary/10 px-3 py-1.5 text-[13px] font-medium text-primary hover:bg-primary/20">Open chat</button>
      </ReviewEmpty>}/>
  </div></QueryClientProvider>
}
