import type { LiveEvent, Mode } from '../api/types'
import type { Draft as ReviewItem } from '../host/lib/review-api'
import type { DraftAnswer, Routine } from '../host/lib/routines-api'
import type { Input, LiveMessage } from '../screens/browser/live'
import type { Entry, Session } from '../screens/activity/sessions'
import type { Update } from '../screens/updates/updatesFeed'

// The mock server's routines, updates, reviews, sessions, logs and terminal.

export type AgentRuntime = {
  routines?: Partial<Routine>[]
  updates?: Partial<Update>[]
  review?: Partial<ReviewItem>[]
  sessions?: Partial<Session>[]
  entries?: Record<string, Partial<Entry>[]>
  logs?: Record<string, string>
  channels?: { id: string; name: string }[]
  /** What the agent makes of the words on the Routines page. */
  draft?: (text: string, draftId?: string) => DraftAnswer
  terminal?: { available: boolean; reason?: string }
  browser?: { available?: boolean; reason?: string; show?: LiveMessage[] }
  counted?: boolean
  plan?: boolean
}

type Call = { url: URL; agent: string; post: boolean; body: any; signal?: AbortSignal | null }

export function runtimeMock({ mode, data, emit, made, stream }: {
  mode: Mode; data: Record<string, AgentRuntime>; emit: (event: LiveEvent) => void; made: () => string
  stream: <T>(start: (send: (event: T) => void, close: () => void) => () => void, signal?: AbortSignal | null) => Response
}) {
  const json = (body: unknown, status = 200) => Response.json(body, { status })
  const refuse = (error: string, status = 400) => json({ error }, status)
  const agents = new Map<string, ReturnType<typeof fill>>()
  const iso = (at: number) => new Date(at).toISOString()

  function fill(from: AgentRuntime = {}) {
    const now = Date.now()
    return {
      ...from,
      routines: (from.routines ?? []).map((r): Routine => ({
        id: made(), name: '', prompt: '', frequency: 'cron', at: iso(now), schedule: '0 8 * * *', enabled: true, nextRun: iso(now + 9e6), running: false, runs: [], total: r.runs?.length ?? 0, ...r,
      })),
      updates: (from.updates ?? []).map((u): Update => ({ id: made(), title: '', text: '', at: now, read: false, ...u })),
      review: (from.review ?? []).map((r): ReviewItem => ({ id: made(), title: '', kind: 'email', draft: '', status: 'waiting', at: now, changedAt: now, ...r })),
      sessions: (from.sessions ?? []).map((s): Session => ({ id: made(), source: 'web', title: '', startedAt: now, activeAt: now, input: 0, output: 0, cost: null, ...s })),
    }
  }
  const of = (agent: string) => {
    if (!agents.has(agent)) agents.set(agent, fill(data[agent]))
    return agents.get(agent)!
  }

  const waits = (r: ReviewItem) => r.status === 'waiting' || r.status === 'failed'
  const terminals = new Map<string, { send?: (text: string) => void; close?: () => void; line: string }>()
  const browsers = new Map<string, { heard: Input[]; send: (message: LiveMessage) => void; close: () => void }>()
  const prompt = '\x1b[36matlas\x1b[0m$ '

  /** What the server says about an agent it has something to say about. */
  function counts(agent: string) {
    if (!data[agent]) return
    const mine = of(agent)
    return {
      updates: mine.updates.filter(u => !u.read).length, review: mine.review.filter(waits).length,
      routineFailed: mine.routines.some(r => (r.enabled || r.frequency === 'once') && r.runs[0]?.status === 'failed'),
    }
  }

  function answer({ url, agent, post, body, signal }: Call): Response | undefined {
    const mine = of(agent)
    const waiting = () => mine.review.filter(waits).length
    const unread = () => mine.updates.filter(u => !u.read).length
    switch (url.pathname) {
      case '/api/schedules': {
        if (post) {
          const { action, id, noUpdates, delivery, ...fields } = body
          const at = mine.routines.findIndex(r => r.id === id)
          if (action !== 'create' && at < 0) return refuse('Unknown schedule.', 404)
          if (/^nonsense/.test(fields.schedule ?? '')) return refuse('This schedule can’t be read. Try “every 30m” or “0 9 * * *”.')
          const change = { ...fields, ...(noUpdates !== undefined && { noUpdates }), ...(delivery !== undefined && { delivery }) }
          if (action === 'create') mine.routines.push(fill({ routines: [change] }).routines[0])
          else if (action === 'delete') mine.routines.splice(at, 1)
          else if (action === 'run') mine.routines[at] = { ...mine.routines[at], running: true }
          else mine.routines[at] = { ...mine.routines[at], ...change, ...(action !== 'update' && { enabled: action === 'resume' }) }
          emit({ type: 'routine', agent })
        }
        return json({ mode, tasks: mine.routines, channels: mine.channels ?? [] })
      }
      case '/api/routines/draft': return json({ draftId: '0123456789abcdef', ...(mine.draft ?? sampleDraft)(body.text, body.draftId) })
      case '/api/updates': {
        if (post) {
          if (body.id && !mine.updates.some(u => u.id === body.id)) return refuse('This is no longer there.', 404)
          if (body.reply) return json({ chat: made() })
          if (body.delete) mine.updates = mine.updates.filter(u => body.id && u.id !== body.id)
          else mine.updates = mine.updates.map(u => !body.id || u.id === body.id ? { ...u, read: body.read } : u)
          emit({ type: 'update', agent, unread: unread() })
        }
        return json({ updates: mine.updates, unread: unread() })
      }
      case '/api/review': {
        if (post) {
          const item = mine.review.find(r => r.id === body.id)
          if (!item) return refuse('This is no longer there.', 404)
          if (body.action === 'delete') mine.review = mine.review.filter(r => r !== item)
          else {
            if (body.action === 'undo' ? !item.sendAt : !waits(item)) return refuse('This draft no longer waits for you.', 409)
            if (/approve|edit/.test(body.action) && body.changedAt !== item.changedAt) return refuse('Your agent changed this draft after you opened it. Read it again first.', 409)
            const status = ({ approve: 'approved', undo: 'waiting', changes: 'changes', decline: 'declined' } as const)[body.action as 'approve']
            if (body.draft !== undefined && body.draft !== item.draft) Object.assign(item, { draft: body.draft, edited: true })
            Object.assign(item, { changedAt: item.changedAt + 1, sendAt: body.action === 'approve' ? Date.now() + 10_000 : undefined, ...(status && { status, feedback: body.feedback }) })
          }
          emit({ type: 'review', agent, id: item.id, waiting: waiting() })
        }
        return json({ items: mine.review, waiting: waiting() })
      }
      case '/api/sessions': {
        const id = url.searchParams.get('id')
        if (id) return json({ messages: (mine.entries?.[id] ?? []).map((e, i) => ({ id: String(i), role: 'assistant', text: '', ...e })) })
        return json({ sessions: mine.sessions, counted: mine.counted ?? true, plan: mine.plan ?? false })
      }
      case '/api/logs': return json({ text: mine.logs?.[url.searchParams.get('file') ?? 'agent'] ?? '' })
      case '/api/browser': {
        const open = browsers.get(agent)
        if (!post) return json({ available: mine.browser?.available ?? true, reason: mine.browser?.reason, open: !!open })
        if (body.action !== 'input') { open?.send({ type: 'closed' }); browsers.delete(agent) }
        else if (!open) return refuse('The browser closed.', 404)
        else open.heard.push(...body.input)
        return json({ ok: true })
      }
      case '/api/browser/view': return stream<LiveMessage>((send, close) => {
        browsers.set(agent, { heard: [], send, close })
        send({ type: 'view', id: made() })
        for (const message of mine.browser?.show ?? []) send(message)
        return () => { browsers.delete(agent) }
      }, signal)
      case '/api/terminal': {
        if (post) {
          if (body.action === 'start') {
            const id = made()
            terminals.set(id, { line: '' })
            return json({ id })
          }
          const open = terminals.get(body.id)
          if (!open) return refuse('This session has ended.', 404)
          if (body.action === 'close') { open.close?.(); terminals.delete(body.id) }
          if (body.action === 'input') for (const key of body.data) {
            if (key !== '\r') { open.line += key; open.send?.(key); continue }
            if (open.line === 'exit') { open.close?.(); terminals.delete(body.id); break }
            open.send?.('\r\n' + (open.line && `You typed ${open.line}.\r\n`) + prompt)
            open.line = ''
          }
          return json({ ok: true })
        }
        const open = terminals.get(url.searchParams.get('id') ?? '')
        if (!url.searchParams.has('id')) return json(mine.terminal ?? { available: true })
        if (!open) return refuse('This session has ended.', 404)
        return stream<{ data?: string; ended?: boolean }>((send, close) => {
          open.send = text => send({ data: btoa(text) })
          open.close = () => { send({ ended: true }); close() }
          open.send('Type help for what you can run, or just hermes to talk to your agent.\r\n' + prompt)
          return () => {}
        }, signal)
      }
    }
  }
  return { answer, counts, browsers }
}

function sampleDraft(text: string): DraftAnswer {
  if (/\?$/.test(text)) return { question: 'What time should I do that?' }
  return { draft: {
    name: 'Morning briefing', schedule: '0 8 * * 1-5', timeZone: 'UTC', when: 'Every weekday at 8:00 AM', channel: '',
    summary: 'I look at your calendar and inbox, and send you a short summary of the day.', prompt: `Do this and report the result: ${text}`,
  } }
}
