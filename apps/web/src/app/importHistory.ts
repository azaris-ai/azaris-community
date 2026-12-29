import { get, post } from '../api/client'
import type { Agent, Message, Mode } from '../api/types'
import { isEffort } from '../screens/conversation/effort'
import { validModel } from '../screens/conversation/models'

// Chats used to live in this browser only. Move them to the server once, and
// remove a browser copy only after the server lists every chat in it.

const prefix = 'azaris.community.history.v1.'
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i

/** Earlier releases kept the main agent's chats under a key with no agent. */
export const oldHistoryKey = (mode: Mode, agent: string) =>
  prefix + (mode === 'external' ? 'live' : mode) + (agent === 'default' ? '' : '.' + agent)

export type ImportedChat = {
  id: string; title: string; updatedAt: number; messages: Message[]
  model?: string; modelProvider?: string; effort?: string
}

const text = (value: unknown) => typeof value === 'string' ? value : ''

/** Keep every chat and turn that can be read, even beside a broken one. */
export function readOldChats(raw: string | null, pending: string | null = null): ImportedChat[] {
  let saved: { chats?: unknown } | null = null, unfinished: any = null
  try { saved = JSON.parse(raw ?? 'null') } catch { /* Nothing readable. */ }
  try { unfinished = JSON.parse(pending ?? 'null') } catch { /* Nothing readable. */ }
  const chats: ImportedChat[] = []
  for (const chat of Array.isArray(saved?.chats) ? saved.chats : []) {
    if (!uuid.test(chat?.id) || chats.some(c => c.id === chat.id)) continue
    const messages = toMessages(chat.id, Array.isArray(chat.turns) ? chat.turns : [])
    if (!messages.length) continue
    chats.push({
      id: chat.id, title: text(chat.title).trim() || 'New chat', updatedAt: messages.at(-1)!.at, messages,
      ...(typeof chat.model?.provider === 'string' && typeof chat.model.id === 'string' && validModel(chat.model.id) &&
        { model: chat.model.id, modelProvider: chat.model.provider }),
      ...(isEffort(chat.effort) && { effort: chat.effort }),
    })
  }
  // A reply that was still running when the page closed was never in the
  // saved history. Keep its question.
  if (uuid.test(unfinished?.sessionId) && text(unfinished.question) && Number.isFinite(unfinished.at)) {
    const chat = chats.find(c => c.id === unfinished.sessionId)
    if (!chat?.messages.some(m => m.at === unfinished.at)) {
      const messages = toMessages(unfinished.sessionId, [{ ...unfinished, error: 'The reply was interrupted.' }], chat?.messages.length)
      if (chat) { chat.messages.push(...messages); chat.updatedAt = unfinished.at }
      else chats.push({ id: unfinished.sessionId, title: unfinished.question.replace(/\s+/g, ' ').slice(0, 80), updatedAt: unfinished.at, messages })
    }
  }
  return chats
}

// The same chat always gets the same message IDs, so sending it twice changes nothing.
function toMessages(chat: string, turns: any[], start = 0): Message[] {
  return turns.flatMap(turn => {
    const at = Number.isFinite(turn?.at) ? turn.at : Date.now()
    const question = text(turn?.question), answer = text(turn?.answer), error = text(turn?.error)
    return [
      ...(question ? [{ role: 'user' as const, at, text: question }] : []),
      ...(answer || error ? [{ role: 'assistant' as const, at, text: answer, ...(error && { error: { message: error } }) }] : []),
    ]
  }).map((message, i) => ({ id: chat.slice(0, 24) + (start + i + 1).toString(16).padStart(12, '0'), ...message }))
}

const batchSize = 200_000

export async function importOldHistory(mode: Mode, agents: Agent[]) {
  for (const { id: agent } of agents) {
    const key = oldHistoryKey(mode, agent)
    let raw: string | null = null, pending: string | null = null
    try {
      raw = localStorage.getItem(key)
      pending = sessionStorage.getItem(key + '.pending')
    } catch { return }
    if (!raw && !pending) continue
    const chats = readOldChats(raw, pending)
    try {
      let batch: ImportedChat[] = [], size = 0
      for (const chat of chats) {
        const length = JSON.stringify(chat).length
        if (batch.length && size + length > batchSize) {
          await post('/api/chats/import', { chats: batch }, { agent })
          batch = []; size = 0
        }
        batch.push(chat); size += length
      }
      if (batch.length) await post('/api/chats/import', { chats: batch }, { agent })
      const { chats: saved } = await get<{ chats: { id: string }[] }>('/api/chats', { agent })
      if (!chats.every(c => saved.some(s => s.id === c.id))) continue
      // Set anything unreadable aside rather than throwing it away.
      if (raw && !readable(raw, chats)) localStorage.setItem(key + '.unread', raw)
      localStorage.removeItem(key)
      sessionStorage.removeItem(key + '.pending')
    } catch { /* The browser copy stays, and the next load tries again. */ }
  }
}

/** Every saved chat with something in it was understood. */
function readable(raw: string, moved: ImportedChat[]) {
  try {
    const { chats } = JSON.parse(raw)
    return Array.isArray(chats) && chats.every(c => (Array.isArray(c?.turns) && !c.turns.length) || moved.some(m => m.id === c?.id))
  } catch { return false }
}
