import type { ChatSessionSummary } from '@/lib/types'
import type { ChatSummary } from '../../api/types'

/** The hosted product's names for the connections both have. */
const names = { chatgpt: 'openai-codex', supergrok: 'xai-oauth', 'claude-plan': 'claude-subscription' } as Record<string, string>
const ours = Object.fromEntries(Object.entries(names).map(([mine, theirs]) => [theirs, mine]))
export const sharedProvider = (provider: string) => names[provider] ?? provider
export const ownProvider = (provider: string) => ours[provider] ?? provider

const made = new WeakMap<ChatSummary, ChatSessionSummary>()

/** A chat as the shared code knows it. */
export function chatSession(c: ChatSummary): ChatSessionSummary {
  let session = made.get(c)
  if (!session) made.set(c, session = {
    id: c.id, session_key: c.id, title: c.title, pinned: c.pinned, archived: c.archived, unread: c.unread, agent_started: c.source === 'agent',
    last_message: c.preview, last_role: c.lastRole, updated_at: new Date(c.updatedAt).toISOString(),
    chat_model: c.model, chat_model_provider: c.modelProvider && sharedProvider(c.modelProvider), chat_effort: c.effort,
  })
  return session
}
