// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { getRoute } from '../../app/router'
import { chatSession } from '../../app/conversation'
import { refreshAgents } from '../../app/store'
import type { AgentRuntime } from '../../mock/runtime'
import { click, find, page, render, start, stop, type, unmount, until } from '../../mock/testing'
import { Routines } from './Routines'

// Requests made at the same moment share one answer until the next timer: let
// it go, or the next test may read this one's.
afterEach(async () => { unmount(); stop(); await new Promise(resolve => setTimeout(resolve)) })

function open(runtime: AgentRuntime = {}, props = {}, job?: string) {
  start({ runtime: { default: runtime }, agents: [{ id: 'default', name: 'Atlas', color: '#3868ee', job }] })
  const calls: { url: string; body: any }[] = []
  const answer = fetch
  vi.stubGlobal('fetch', (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') calls.push({ url, body: JSON.parse(init.body as string) })
    return answer(url, init)
  })
  render(<Routines agent="default" name="Atlas" setupNeeded={false} onSetup={() => {}} {...props}/>)
  return calls
}
const card = () => page.querySelector('li')
const form = () => page.querySelector('form[aria-label="Edit routine"]')
const field = (label: string) => [...form()!.querySelectorAll('label')].find(l => l.textContent === label)!.parentElement!.querySelector<HTMLInputElement>('input, textarea')!
const box = () => find('Describe a routine') as HTMLTextAreaElement
const briefing = { id: 'r1', name: 'Morning briefing', prompt: 'Brief me', timeZone: 'UTC' }

describe('drafting a routine', () => {
  it('drafts from plain words, and creates nothing before the owner says so', async () => {
    const calls = open({ channels: [{ id: 'telegram', name: 'Telegram' }] })
    await until(() => find('Brief me every weekday at 8am'))
    await type(box(), 'Brief me each weekday')
    await click('Draft routine')
    await until(() => find('Create routine'))
    expect(page.textContent).toContain('nothing runs until you create it')
    expect(page.textContent).toContain('Every weekday at 8:00 AM')
    expect(calls.map(c => c.url)).toEqual(['/api/routines/draft'])
    expect(calls[0].body).toMatchObject({ text: 'Brief me each weekday', timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone })
    await click('Create routine')
    await until(() => card())
    expect(calls[1].body).toMatchObject({ action: 'create', name: 'Morning briefing', schedule: '0 8 * * 1-5', noUpdates: false, delivery: '' })
    expect(page.textContent).toContain('Created “Morning briefing”.')
    expect(box().value).toBe('')
  })

  it('answers the agent’s question, and keeps the same draft', async () => {
    const calls = open({ draft: (text, id) => id
      ? { draft: { name: 'Rota', schedule: '0 9 * * 1', timeZone: 'UTC', when: 'Every Monday at 9:00 AM', summary: 'I check the rota.', prompt: text, channel: '', check: { kind: 'script_wake', target: 'x.py' }, needs: 'Connect your calendar first.' } }
      : { question: 'What time?' } })
    await until(box)
    await type(box(), 'Check the rota')
    await click('Draft routine')
    await until(() => page.textContent!.includes('Atlas asks: What time?'))
    await type(find('Your answer')!, 'At nine')
    await click('Send')
    await until(() => find('Create routine'))
    expect(calls[1].body.draftId).toBe('0123456789abcdef')
    expect(page.textContent).toContain('The first run checks it works.')
    expect(page.textContent).toContain('Connect your calendar first.')
  })

  it('says why a draft failed, with a way on', async () => {
    open({ draft: () => ({ error: 'Your agent didn’t write a routine.', reply: 'I can’t do that.' }) })
    await until(box)
    await type(box(), 'Do it')
    await click('Draft routine')
    await until(() => page.querySelector('[role=alert]'))
    expect(page.textContent).toContain('I can’t do that.')
    expect(['Try again', 'Ask in chat', 'Dismiss'].every(name => find(name))).toBe(true)
    await click('Ask in chat')
    expect(getRoute().page).toBe('chat')
  })
})

describe('what an agent without routines is offered', () => {
  it('fits what it does', async () => {
    open({}, {}, 'You handle customer support tickets and our Stripe store orders.')
    await act(refreshAgents)
    await until(() => find('Text me yesterday\'s sales every morning at 8'))
    expect(find('Check the support inbox every 30 minutes and flag anything urgent')).toBeTruthy()
    await click('ask Atlas in chat')
    expect(getRoute().page).toBe('chat')
  })
})

describe('the routines', () => {
  it('shows a failure on its card, and opens the run as its chat', async () => {
    const day = new Date(Date.now() - 86_400_000).toISOString()
    open({ routines: [{ ...briefing, total: 4, runs: [{ startedAt: day, finishedAt: day, status: 'failed', output: 'The key was refused.', chatId: 'c-9', model: 'gpt-6-luna' }] }] })
    await until(() => card()?.textContent!.includes('failed'))
    expect(card()!.textContent).toContain('The key was refused.')
    expect(card()!.textContent).toContain('Runs:4')
    expect(card()!.textContent).toContain('Model:gpt-6-luna')
    await click('Open run')
    expect(getRoute()).toMatchObject({ page: 'chat', session: 'c-9' })
  })

  it('edits in place, and leaves the schedule alone unless it changed', async () => {
    const calls = open({ routines: [briefing] })
    await click('Edit')
    await type(field('Name'), 'Evening briefing')
    await click('Save changes')
    await until(() => !form() && card()!.textContent!.includes('Evening briefing'))
    expect(calls[0].body).toEqual({ action: 'update', id: 'r1', name: 'Evening briefing', prompt: 'Brief me', noUpdates: false, delivery: '' })
    await click('Edit')
    await type(field('Schedule'), '0 9 * * *')
    await click('Save changes')
    await until(() => calls.length === 2)
    expect(calls[1].body).toMatchObject({ schedule: '0 9 * * *', timeZone: 'UTC' })
    await until(() => !form())
    await click('Edit')
    await type(field('Schedule'), 'nonsense')
    await click('Save changes')
    await until(() => form()?.querySelector('[role=alert]'))
    expect(field('Schedule').value).toBe('nonsense')
  })

  it('keeps an old routine without a zone in UTC, and says so', async () => {
    const calls = open({ routines: [{ ...briefing, timeZone: undefined }] })
    vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockReturnValue({ timeZone: 'Asia/Tokyo' } as Intl.ResolvedDateTimeFormatOptions)
    try {
      await click('Edit')
      expect(form()!.textContent).toContain('Times are in UTC.')
      await type([...form()!.querySelectorAll<HTMLInputElement>('input')][1], '0 9 * * *')
      await click('Save changes')
      await until(() => calls.length)
      expect(calls[0].body).toMatchObject({ schedule: '0 9 * * *', timeZone: 'UTC' })
    } finally { vi.restoreAllMocks() }
  })

  it('can turn on any routine that is off', async () => {
    const day = new Date(Date.now() - 86_400_000).toISOString()
    open({ routines: [{ ...briefing, frequency: 'once', at: day, enabled: false, runs: [{ startedAt: day, finishedAt: day, status: 'failed', output: 'No.' }] }] })
    await until(() => card())
    expect(find('Resume')).toBeTruthy()
  })

  it('offers to make a busy, silent routine free, in the owner’s own words', async () => {
    open({ routines: [{ ...briefing, name: 'Inbox', schedule: 'every 30m', week: { runs: 336, woke: 336, found: 2, tokens: 9 } }] })
    await until(() => find('Make it free'))
    expect(page.textContent).toContain('This routine woke Atlas about 48 times a day')
    await click('Make it free')
    const { agent, session } = getRoute()
    expect(chatSession(agent!, session!).get().draft).toContain('My “Inbox” routine woke you 336 times')
  })

  it('asks once before it deletes, and runs without asking', async () => {
    const calls = open({ routines: [briefing] })
    await click('Run now')
    await until(() => calls.length)
    await click('Delete')
    expect(calls).toHaveLength(1)
    await click('Confirm delete')
    await until(() => !card())
    expect(calls.map(c => c.body.action)).toEqual(['run', 'delete'])
  })

  it('asks for a model first', () => {
    const onSetup = vi.fn()
    open({}, { setupNeeded: true, onSetup })
    find('Set up model')!.click()
    expect(onSetup).toHaveBeenCalled()
    expect(box()).toBeUndefined()
  })

  it('says so when it missed a run, and shows a run that goes on', async () => {
    const day = new Date(Date.now() - 86_400_000).toISOString()
    open({ routines: [{ ...briefing, running: true, runs: [{ startedAt: day, finishedAt: day, status: 'missed', output: '' }] }] })
    await until(() => page.textContent!.includes('your computer was asleep at this time'))
    expect(card()!.textContent).toContain('· missed')
    expect((find('Run now') as HTMLButtonElement).disabled).toBe(true)
  })

  it('keeps a channel that is no longer connected', async () => {
    const calls = open({ channels: [{ id: 'telegram', name: 'Telegram' }], routines: [{ ...briefing, delivery: 'slack' }] })
    await click('Edit')
    expect(form()!.textContent).toContain('Slack (not connected)')
    await type(field('Name'), 'Evening briefing')
    await click('Save changes')
    await until(() => calls.length)
    expect(calls[0].body.delivery).toBe('slack')
  })

  it('leaves them to a gateway that isn’t ours', async () => {
    start({ mode: 'external' } as never)
    render(<Routines agent="default" name="Atlas" setupNeeded={false} onSetup={() => {}}/>)
    await until(() => page.textContent!.includes('Manage schedules on the machine that runs your Hermes gateway.'))
    expect(box()).toBeUndefined()
  })
})
