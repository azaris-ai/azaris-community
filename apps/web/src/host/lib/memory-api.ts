import type { LearnedState } from '@/lib/learned-facts'
import { dedupeEntries, MEMORY_CHAR_LIMIT, notebookChars, parseMemories, USER_CHAR_LIMIT, type Notebook } from '@/lib/memories'
import { queryKeys } from '@/lib/query-keys'
import type { LearningEvent, LearningEventStatus } from '@/lib/types'
import { get, post } from '../../api/client'
import { queryClient } from '../../app/queryClient'
import { readProfile } from '../../screens/files/api'

// The Memories page's requests, answered by this app's own server.

/** The notebook as it is on the disk, whether or not the agent runs. */
export async function loadMemories(agent: string): Promise<Notebook> {
  const { files } = await readProfile(agent), raw = (file: string) => files.find(f => f.file === file)?.content ?? ''
  const user = raw('USER.md'), memory = raw('MEMORY.md'), entries = { user: parseMemories(user), memory: parseMemories(memory) }
  return {
    entries: dedupeEntries([...entries.user, ...entries.memory]), live: true, files: entries,
    capacity: { user: { chars: notebookChars(user), limit: USER_CHAR_LIMIT }, memory: { chars: notebookChars(memory), limit: MEMORY_CHAR_LIMIT } },
  }
}

export type Change = {
  id: string
  file: 'MEMORY.md' | 'USER.md'
  summary: string
  at: string
  status: 'new' | 'dismissed' | 'undone'
  added?: string[]
  removed?: string[]
}
type Changes = { changes: Change[] }

const statuses: Record<Change['status'], LearningEventStatus> = { new: 'needs_review', dismissed: 'dismissed', undone: 'reverted' }
const event = ({ id, file, summary, at, status, added, removed }: Change): LearningEvent =>
  ({ id, display_path: file, source: 'agent', new_revision_id: '', status: statuses[status], summary, added, removed, created_at: at })

export const listLearningEvents = async (agent: string) => (await get<Changes>('/api/memory-changes', { agent })).changes.map(event)

export async function actOnLearningEvent(agent: string, id: string, action: 'dismiss' | 'revert') {
  const { changes } = await post<Changes>('/api/memory-changes', { id, action: action === 'revert' ? 'undo' : action }, { agent })
  const change = changes.find(c => c.id === id)
  if (!change) throw Error('This is no longer there.')
  return event(change)
}

export type Fact = { id: string; content: string; created_at: string; scope?: 'shared' | 'agent' }
/** Live's memory is for all the agents. It can be switched off, or away. null
 * where nothing learns from the chats. */
export type Learned = { items: Fact[]; total: number; everyone?: boolean; on?: boolean; away?: boolean } | null
export type AgentLearned = LearnedState & { everyone?: boolean; off?: boolean }

export async function loadLearned(agent: string): Promise<AgentLearned | null> {
  try {
    const learned = await get<Learned>('/api/local-memory', { agent })
    return learned && {
      available: true, entitled: true, truncated: learned.total > learned.items.length, degraded: learned.away, everyone: learned.everyone, off: learned.on === false,
      conclusions: learned.items.map(fact => ({ scope: 'agent', ...fact, agent_name: '' })),
    }
  } catch {
    // What was read before stays on the page, which says that this failed.
    const before = queryClient.getQueryData<AgentLearned | null>(queryKeys.learned(agent))
    return before === null ? null : { available: true, entitled: true, conclusions: [], ...before, degraded: true }
  }
}

export const forgetLearned = (agent: string, id: string) => post('/api/local-memory', { forget: id }, { agent })
export const forgetAllLearned = (agent: string) => post('/api/local-memory', { clear: true }, { agent })
export const setLearning = (agent: string, on: boolean) => post('/api/local-memory', { on }, { agent })
