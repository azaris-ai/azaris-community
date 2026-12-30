import { senderId } from '@/app/_components/chat-senders'
import { withFiles } from '@/app/_components/agent-media'
import { fileMarker } from '@/lib/agent-files'
import type { ApprovalChoice, ChatMessage } from '@/lib/chat-types'
import { storedWorkSeconds } from '@/lib/reply-work'
import { secretRequestId } from '@/lib/secret-answer'
import type { Message, Step } from '../../api/types'
import { pages } from './pages'

// This app's messages in the words of the shared chat (shared/).

/** What was just said to a card, before the server repeats it. */
export type Said = { answer?: string; error?: string }

type Context = {
  chat: string
  /** The reply that is on its way. */
  live?: boolean
  /** The server is gone, so nobody knows what the agent is doing. */
  lost?: boolean
  /** The error is told elsewhere on the page. */
  quiet?: boolean
  /** When the message it answers was sent. */
  asked?: number
  suggestions?: string[]
  /** What Azaris said about it: that it went on after a restart. */
  note?: string
  said?: Record<string, Said | undefined>
}

const choices = ['once', 'session', 'always', 'deny']
const isChoice = (c: string | undefined): c is ApprovalChoice => choices.includes(c ?? '')

// The cards add "try again" themselves.
const trimmed = (error?: string) => error?.replace(/\.?( Try again)?\.?$/, '')

function approval(step: Step, at: number, seq: number, open: boolean, said?: Said) {
  const answer = step.answer ?? said?.answer, { label, detail = '', plain } = step
  const offered = (step.choices ?? []).filter(isChoice)
  return {
    id: step.id, runId: step.id, at, seq,
    command: detail, explanation: plain, description: label === plain ? '' : label,
    choices: offered.length ? offered : ['once', 'deny'] as ApprovalChoice[],
    status: open && !answer ? 'pending' as const : 'responded' as const,
    ...(isChoice(answer) && { choice: answer }), unanswered: !answer,
    // What the plain words can't tell whole is shown from the start.
    unclear: !(plain && !step.unclear),
    // Azaris asks about apps in its own words, so there is no command to show.
    ...(plain && plain === label && { noun: 'request' }),
    error: trimmed(said?.error),
  }
}

function question(step: Step, at: number, seq: number, open: boolean, said?: Said) {
  const answer = step.answer ?? said?.answer
  return {
    id: step.id, runId: step.id, questionId: step.id, at, seq, answer,
    question: [step.label, step.detail].filter(Boolean).join('\n\n'), options: step.choices ?? [], multiSelect: !!step.multi,
    status: answer ? 'responded' as const : open ? 'pending' as const : 'expired' as const,
    error: trimmed(said?.error),
  }
}

export function toShared(m: Message, { chat, live = false, lost, quiet, asked, suggestions, note, said = {} }: Context): ChatMessage {
  const { id, at, text, files } = m
  if (m.role === 'user') return {
    id, at, role: 'user', senderId: senderId(m), content: [text, files?.map(fileMarker).join('\n')].filter(Boolean).join('\n\n'),
  }
  const shared: ChatMessage = {
    id, at, role: 'assistant', content: withFiles(text, files), copyText: text, streaming: live && !m.error, suggestions,
    toolCalls: [], thoughts: [], approvals: [], questions: [], secretRequests: [], tasks: [],
    ...(note && { resumed: note }),
    ...(m.error && !quiet && { error: m.error.message }),
    ...(!live && (m.stopped || m.error) && { cutOff: true }),
    ...(!live && { workedSeconds: storedWorkSeconds(asked, at) }),
  }
  const steps = m.steps ?? []
  const planned = steps.some(s => s.kind === 'plan')
  steps.forEach((step, seq) => {
    const place = Math.min(step.pos ?? 0, text.length), open = live && step.status === 'pending', running = live && step.status === 'running'
    if (step.kind === 'thinking') shared.thoughts!.push({ id: step.id, text: step.detail || step.label, at: place, seq })
    else if (step.kind === 'plan') shared.plan = step.plan ?? []
    // The list itself shows, so the call that wrote it has nothing to add.
    else if (step.kind === 'tool' && planned && /^todo(_list)?$/.test(step.tool ?? '')) return
    // Reading up on earlier chats is no tool the agent chose, so it has only its own words.
    else if (step.kind === 'tool') shared.toolCalls!.push({
      id: step.id, tool: step.tool && step.tool !== 'long_chat' ? step.tool : step.label, label: step.detail, at: place, seq,
      status: running ? 'running' : 'completed', failed: step.status === 'failed',
    })
    else if (step.kind === 'approval') shared.approvals!.push(approval(step, place, seq, open, said[step.id]))
    else if (step.kind === 'question') shared.questions!.push(question(step, place, seq, open, said[step.id]))
    else if (step.kind === 'helper') shared.tasks!.push({
      id: step.id, goal: step.label, summary: step.detail, durationSeconds: step.ms && Math.round(step.ms / 1000),
      status: running ? 'running' : step.status === 'failed' ? 'failed' : step.status === 'done' ? 'completed' : 'unknown',
    })
    else shared.secretRequests!.push({
      requestId: secretRequestId(chat, step.id), runId: step.id, label: step.label, reason: step.detail ?? '',
      status: open ? 'pending' : step.answer === 'Saved' ? 'provided' : step.status === 'answered' ? 'declined' : 'expired',
    })
  })
  if (!shared.streaming) return shared
  const last = steps.filter(s => s.kind !== 'plan').at(-1), page = pages(text).find(p => typeof p !== 'string' && 'writing' in p)
  shared.lastEvent = last?.status === 'running' && last.kind === 'thinking' ? 'reasoning' : last?.status === 'running' ? 'tool' : 'text'
  if (lost) shared.notice = 'Reconnecting…'
  else if (page && typeof page !== 'string') shared.notice = 'Making a page: ' + page.title
  // Otherwise the words that are there already would count as the status.
  shared.longRunning = !!shared.notice || steps.some(s => s.status === 'pending' || (s.kind === 'helper' && s.status === 'running'))
  return shared
}

/** Where the model changed: at the message that was the first to run on the
 * new one. */
export function modelChanges(messages: Message[]) {
  const changes: { model: string; at: number }[] = []
  let model = '', asked: Message | undefined
  for (const m of messages) {
    if (m.role === 'user') asked = m
    if (m.role !== 'assistant' || !m.model) continue
    if (model && model !== m.model) changes.push({ model: m.model, at: (asked ?? m).at })
    model = m.model
    asked = undefined
  }
  return changes
}
