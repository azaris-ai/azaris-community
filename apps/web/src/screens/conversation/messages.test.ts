import { expect, it } from 'vitest'
import type { Message, Step } from '../../api/types'
import { modelChanges, toShared } from './messages'
import { pages } from './pages'

const step = (extra: Partial<Step>): Step => ({ id: 's', kind: 'tool', label: 'Worked', status: 'done', at: 0, ...extra })
const reply = (steps: Step[], extra: Partial<Message> = {}): Message => ({ id: 'a', role: 'assistant', at: 5000, text: 'Before. After.', steps, ...extra })
const shared = (steps: Step[], context = {}, extra?: Partial<Message>) => toShared(reply(steps, extra), { chat: 'c', ...context })

it('puts each kind of step where the shared chat shows it', () => {
  const m = shared([
    step({ id: 't', tool: 'terminal', detail: 'ls', pos: 8 }), step({ id: 'f', status: 'failed', pos: 99 }), step({ id: 'l', tool: 'long_chat', label: 'Read up on this chat' }),
    step({ id: 'k', kind: 'thinking', detail: 'Hm.' }), step({ id: 'h', kind: 'helper', label: 'Look it up', ms: 2400 }),
  ], { asked: 1000 })
  expect(m.toolCalls).toMatchObject([
    { id: 't', tool: 'terminal', label: 'ls', at: 8, status: 'completed', failed: false },
    { id: 'f', tool: 'Worked', at: 14, failed: true }, { id: 'l', tool: 'Read up on this chat', at: 0 },
  ])
  expect(m.thoughts).toMatchObject([{ id: 'k', text: 'Hm.' }])
  expect(m.tasks).toMatchObject([{ id: 'h', goal: 'Look it up', durationSeconds: 2, status: 'completed' }])
  expect(m.workedSeconds).toBe(4)
})

it('keeps a card open only while its reply waits for it', () => {
  const ask = step({ kind: 'approval', status: 'pending', label: 'Recursive delete', detail: 'rm -r build', plain: 'It will delete files.', choices: ['once', 'forever', 'deny'] })
  expect(shared([ask], { live: true }).approvals).toMatchObject([{ status: 'pending', choices: ['once', 'deny'], command: 'rm -r build', explanation: 'It will delete files.', unclear: false }])
  expect(shared([ask]).approvals).toMatchObject([{ status: 'responded', unanswered: true }])
  expect(shared([ask], { live: true, said: { s: { answer: 'deny' } } }).approvals).toMatchObject([{ status: 'responded', choice: 'deny' }])
  // It adds "try again" itself.
  expect(shared([ask], { live: true, said: { s: { error: 'That didn’t work. Try again.' } } }).approvals).toMatchObject([{ status: 'pending', error: 'That didn’t work' }])
  const question = step({ kind: 'question', status: 'pending', label: 'When?' })
  expect([shared([question], { live: true }), shared([question]), shared([{ ...question, status: 'answered', answer: 'Now' }])].map(m => m.questions![0].status)).toEqual(['pending', 'expired', 'responded'])
})

it('tells a saved private value from a declined one and a missed one', () => {
  const secret = (extra: Partial<Step>, context = {}) => shared([step({ kind: 'secret', ...extra })], context).secretRequests![0].status
  expect(secret({ status: 'pending' }, { live: true })).toBe('pending')
  expect(secret({ status: 'answered', answer: 'Saved' })).toBe('provided')
  expect(secret({ status: 'answered' })).toBe('declined')
  expect(secret({ status: 'failed' })).toBe('expired')
})

it('shows the task list in place of the calls that wrote it', () => {
  const plan = [{ text: 'Look', status: 'completed' as const }, { text: 'Write', status: 'in_progress' as const }]
  const call = step({ id: 'c', tool: 'todo_list' }), list = step({ id: 'p', kind: 'plan', status: 'running', plan })
  const m = shared([call, list, step({ id: 't', tool: 'terminal' })], { live: true })
  expect([m.plan, m.toolCalls!.map(c => c.id), m.secretRequests, m.lastEvent, m.cutOff]).toEqual([plan, ['t'], [], 'text', undefined])
  // An agent that can't tell its list still says that it planned.
  expect(shared([call])).toMatchObject({ toolCalls: [{ id: 'c' }] })
  expect(shared([list], {}, { stopped: true }).cutOff).toBe(true)
  expect(shared([{ ...list, plan: [] }]).plan).toEqual([])
})

it('says what a reply on its way is doing', () => {
  const doing = (steps: Step[], context = {}, extra?: Partial<Message>) => { const m = shared(steps, { live: true, ...context }, extra); return [m.lastEvent, m.notice] }
  expect(doing([])).toEqual(['text', undefined])
  expect(doing([step({ status: 'running' })])).toEqual(['tool', undefined])
  expect(doing([step({ status: 'running', kind: 'thinking' })])).toEqual(['reasoning', undefined])
  expect(doing([], { lost: true })).toEqual(['text', 'Reconnecting…'])
  expect(doing([], {}, { text: 'Look:\n```azaris-page Budget\n<p>' })).toEqual(['text', 'Making a page: Budget'])
})

it('marks where the model changed, at the question that ran on it', () => {
  const m = (at: number, role: 'user' | 'assistant', model?: string): Message => ({ id: 'm' + at, role, at, text: '', model })
  expect(modelChanges([m(1, 'user'), m(2, 'assistant', 'one'), m(3, 'user'), m(4, 'assistant', 'two'), m(5, 'user'), m(6, 'assistant')])).toEqual([{ model: 'two', at: 3 }])
})

it('takes pages out of the words', () => {
  expect(pages('Look:\n```azaris-page Budget\n<p>1</p>\n```\nDone.')).toEqual(['Look:\n', { title: 'Budget', html: '<p>1</p>\n' }, '\nDone.'])
  expect(pages('```azaris-page\n<p>')).toEqual([{ title: 'Page', writing: true }])
})
