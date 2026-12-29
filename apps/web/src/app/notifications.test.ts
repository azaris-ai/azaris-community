// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ChatSummary } from '../api/types'
import { start, stop } from '../mock/testing'
import { hear } from './notifications'
import { setEnabled } from './preferences'
import { getRoute, navigate } from './router'
import { blankChat, getState, resetStoreForTests } from './store'

let shown: { title: string; body: string; onclick?: () => void }[]
let focused = false

beforeEach(() => {
  vi.useFakeTimers()
  start()
  resetStoreForTests({ phase: 'ready', agents: [{ id: 'default', name: 'Atlas', color: '#3868ee' }, { id: 'fern', name: 'Fern', color: '#22c55e' }] })
  shown = []
  vi.stubGlobal('Notification', class {
    static permission = 'granted'
    onclick?: () => void
    constructor(readonly title: string, readonly options: { body: string }) { shown.push(Object.assign(this, { body: options.body })) }
    close() {}
  })
  vi.spyOn(document, 'hasFocus').mockImplementation(() => focused)
  vi.spyOn(window, 'focus').mockImplementation(() => {})
  focused = false
  setEnabled('notifications', true)
  navigate('/app/chat/default?session=one')
})
afterEach(() => { vi.useRealTimers(); stop() })

const chat = (id: string, extra: Partial<ChatSummary> = {}) => blankChat(id, { title: 'Garden', preview: '**Done** with it', ...extra })
const ended = (agent: string, id: string, extra?: Partial<ChatSummary>) =>
  hear({ type: 'chat', agent, ...chat(id, { unread: true, ...extra }) }, chat(id, { running: true }))
const wait = () => vi.advanceTimersByTime(500)

it('names the agent and opens the chat', () => {
  ended('fern', 'two')
  wait()
  expect(shown).toMatchObject([{ title: 'Fern', body: 'Done with it' }])
  shown[0].onclick!()
  expect(getRoute()).toMatchObject({ page: 'chat', agent: 'fern', session: 'two' })
  expect(getState().active).toBe('fern')
})

it('stays quiet about the chat someone is looking at', () => {
  focused = true
  ended('default', 'one')
  wait()
  expect(shown).toHaveLength(0)
  ended('default', 'other')
  wait()
  expect(shown).toHaveLength(1)
})

it('makes one notification of replies that arrive together', () => {
  ended('fern', 'two')
  ended('fern', 'three')
  ended('fern', 'four')
  wait()
  expect(shown.map(n => n.body)).toEqual(['Done with it (+2 more)'])
})

it('says at once when an agent needs an answer', () => {
  hear({ type: 'chat', agent: 'fern', ...chat('two', { running: true, needsYou: true }) }, chat('two', { running: true }))
  expect(shown).toMatchObject([{ title: 'Fern needs you', body: 'Waiting for your answer in “Garden”' }])
})

it('does nothing when turned off, or for an archived chat or a routine’s run', () => {
  ended('fern', 'run', { source: 'routine' })
  ended('fern', 'two', { archived: true })
  setEnabled('notifications', false)
  ended('fern', 'three')
  wait()
  expect(shown).toHaveLength(0)
})
