// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentRuntime } from '../../mock/runtime'
import { click, find, page, press, render, start, stop, type, unmount, until } from '../../mock/testing'
import { Review } from './Review'

afterEach(() => { unmount(); stop() })

const drafts: AgentRuntime['review'] = [
  { id: 'a', title: 'Re: Invoice', kind: 'email', to: 'dana@example.com', original: 'When?', draft: 'Tomorrow.', at: 3, changedAt: 7 },
  { id: 'b', title: 'Plant sale', kind: 'post', draft: 'Saturday!', at: 2, changedAt: 1 },
]
async function open(review = drafts) {
  start({ runtime: { default: { review } } })
  const calls: any[] = [], answer = fetch
  vi.stubGlobal('fetch', (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') calls.push(JSON.parse(init.body as string))
    return answer(url, init)
  })
  render(<Review agent="default" name="Atlas"/>)
  await until(() => page.querySelector('#review-draft, h1 + p + button'))
  return calls
}
const draft = () => find('Draft') as HTMLTextAreaElement
const title = () => page.querySelector('.review-item-in h2')?.textContent

describe('the Review page', () => {
  it('sends what the owner reads, with their edit and the version they saw', async () => {
    const calls = await open()
    expect(title()).toBe('Re: Invoice')
    await type(draft(), 'On Thursday.')
    await click('Send')
    await until(() => title() === 'Plant sale')
    expect(calls).toEqual([{ id: 'a', action: 'approve', changedAt: 7, draft: 'On Thursday.' }])
    expect(page.textContent).toContain('In queue1')
  })

  it('takes a decision back while it can', async () => {
    const calls = await open()
    await click('Send')
    await until(() => title() === 'Plant sale')
    await click(/^In queue/)
    await click('Undo')
    await until(() => page.textContent!.includes('Needs you2'))
    expect(calls[1]).toEqual({ id: 'a', action: 'undo' })
    expect(title()).toBe('Re: Invoice')
  })

  it('asks for a change, and declines with a reason', async () => {
    const calls = await open()
    await type(find('Ask for a change')!, 'Kinder please')
    await click('Ask for this change')
    await until(() => page.textContent!.includes('Revising: “Kinder please”'))
    await press(document.body, 'j')
    expect(title()).toBe('Plant sale')
    await click('Don\'t send, with a reason')
    await click('Spam')
    await until(() => calls.length === 2)
    expect(calls).toEqual([{ id: 'a', action: 'changes', feedback: 'Kinder please' }, { id: 'b', action: 'decline', feedback: 'Spam' }])
  })

  it('asks again before a reply goes to someone new', async () => {
    const calls = await open([{ ...drafts![0], to: 'dana@example.com, sam@example.org', newTo: ['sam@example.org'] }])
    await click('Send')
    expect(document.body.textContent).toContain('sam@example.org isn\'t on this conversation. Only send if you meant to add them.')
    expect(document.activeElement).toBe(find('Cancel'))
    await press(document.body, 'd')
    await click('Cancel')
    expect(calls).toHaveLength(0)
    await click('Send')
    await click('Send anyway')
    await until(() => calls.length)
    expect(calls).toEqual([{ id: 'a', action: 'approve', changedAt: 7, draft: 'Tomorrow.', newTo: true }])
  })

  it('keeps its keys away from a field', async () => {
    const calls = await open()
    await press(draft(), 'd')
    expect(calls).toHaveLength(0)
    await press(document.body, 'j')
    expect(title()).toBe('Plant sale')
    await press(document.body, 'd')
    await until(() => calls.length)
    expect(calls[0]).toMatchObject({ id: 'b', action: 'decline' })
  })

  it('shows one kind at a time', async () => {
    await open()
    await click('Posts 1')
    expect(title()).toBe('Plant sale')
    expect(page.querySelectorAll('aside li')).toHaveLength(1)
    await click('All 2')
    expect(page.querySelectorAll('aside li')).toHaveLength(2)
  })

  it('offers a failed one again, and explains an empty page', async () => {
    await open([{ ...drafts![0], status: 'failed', result: 'The mail server refused it' }])
    expect(page.textContent).toContain('Sending failed: The mail server refused it.')
    expect(find('Resend')).toBeTruthy()
    unmount(); stop()
    await open([{ ...drafts![0], result: 'Your agent finished without rewriting this.' }])
    expect(page.textContent).toContain('Your agent finished without rewriting this.')
    unmount(); stop()
    await open([])
    expect(page.textContent).toContain('Nothing to review yet.')
  })
})
