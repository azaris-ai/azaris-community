import { UpdatesFeed } from '@/app/app/updates/updates-feed'
import type { UpdateCard } from '@/lib/updates-feed'
import { post } from '../../api/client'
import { useClock } from '../../app/clock'
import { openChat } from '../../app/openChat'
import { useStatus } from '../../app/store'
import { useRead } from '../useRead'
import type { UpdateList } from './updatesFeed'

/** The hosted product's page (shared/), with this app's updates. */
export function Updates({ agent, name }: { agent: string; name: string }) {
  const { data, error } = useRead<UpdateList>(agent, '/api/updates', { on: ['update'] })
  const status = useStatus()
  useClock()
  const change = <T,>(body: object) => post<T>('/api/updates', body, { agent })
  return <div className="tw h-full min-h-0"><UpdatesFeed agentName={name} problem={error}
    cards={data?.updates.map(({ id, title, text, at, read, kind }): UpdateCard => ({
      id, kind: kind ?? 'note', title: title || 'Note from ' + name, body: text, at: new Date(at).toISOString(), unread: !read,
    }))}
    nothing={status?.mode === 'live' && !status.managed ? 'Updates come from agents that Azaris runs. Your gateway keeps its own.' : undefined}
    onRead={() => { change({ read: true }).catch(() => { /* The next look tries again. */ }) }}
    onClear={id => change({ id, delete: true })}
    onReply={async id => openChat(agent, (await change<{ chat: string }>({ id, reply: true })).chat)}/></div>
}
