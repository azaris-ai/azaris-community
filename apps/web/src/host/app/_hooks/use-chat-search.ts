import { useEffect, useState } from 'react'
import { CHAT_SEARCH_DEBOUNCE_MS, CHAT_SEARCH_MIN, type ChatSearchHit } from '@/lib/chat-search'
import { get } from '../../../api/client'
import type { SearchHit } from '../../../api/types'
import { findChat } from '../../../app/store'

/** Routine runs are on Updates and Activity, not among the chats. */
const listed = (h: SearchHit) => findChat(h.agent, h.chat)?.source !== 'routine'

const hit = (h: SearchHit): ChatSearchHit => ({
  agent_id: h.agent, session_key: h.chat, title: h.title.trim() || 'New chat', preview: '', updated_at: new Date(h.at).toISOString(),
  archived: h.archived ?? !!findChat(h.agent, h.chat)?.archived, title_match: !h.snippet, snippet: h.snippet || undefined,
})

/** What the server found for the words typed, in every agent's messages.
 * `hits` is null until it has answered for these words. */
export function useChatSearch(query: string, agent: string) {
  const q = query.trim(), wanted = q.length >= CHAT_SEARCH_MIN
  const [found, setFound] = useState<{ q: string; hits: ChatSearchHit[] }>()
  useEffect(() => {
    if (!wanted) return
    const controller = new AbortController(), { signal } = controller
    const timer = setTimeout(async () => {
      try {
        const { hits } = await get<{ hits: SearchHit[] }>('/api/chats/search?all=1&q=' + encodeURIComponent(q), { agent, signal })
        setFound({ q, hits: hits.filter(listed).map(hit) })
      } catch { if (!signal.aborted) setFound({ q, hits: [] }) }
    }, CHAT_SEARCH_DEBOUNCE_MS)
    return () => { clearTimeout(timer); controller.abort() }
  }, [agent, q, wanted])
  const hits = wanted && found?.q === q ? found.hits : null
  return { hits, searching: wanted && !hits }
}
