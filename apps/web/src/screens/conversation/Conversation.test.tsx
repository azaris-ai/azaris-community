// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, expect, it } from 'vitest'
import type { Status } from '../../api/types'
import { getState, resetStoreForTests, startStore, useStatus } from '../../app/store'
import { setEnabled } from '../../app/preferences'
import { uuid, type MockOptions } from '../../mock/server'
import { click, find, page, press, render, start, stop, type, unmount, until } from '../../mock/testing'
import { Conversation } from './Conversation'

const id = uuid(1)

function Page() {
  const status = useStatus()
  return status ? <Conversation agent="default" id={id} name="Atlas" status={status as Status}/> : null
}
async function show(options: MockOptions = {}) {
  const server = start({ mode: 'external', ...options })
  await startStore()
  render(<Page/>)
  await until(() => find('Message'))
  return server
}
const box = () => find('Message') as HTMLTextAreaElement
const composer = () => page.querySelector<HTMLElement>('[data-composer]')!
const banner = () => page.querySelector('.tw > [role=alert], .tw > [role=status]')?.textContent ?? ''
afterEach(() => { unmount(); stop() })

it('greets an empty chat, sends with Enter and shows the reply', async () => {
  const server = await show({ reply: () => ({ text: '**Hello** back.', steps: [{ label: 'Searched the web', tool: 'web_search' }] }) })
  await until(() => page.textContent!.includes('Say hello to Atlas.'))
  expect(find('Send')).toMatchObject({ disabled: true })
  await type(box(), 'Hi there')
  await press(box(), 'Enter')
  await until(() => page.querySelector('[data-transcript] strong')?.textContent === 'Hello')
  expect(page.querySelector('[data-transcript]')!.textContent).toContain('Hi there')
  await until(() => /searched the web/i.test(page.textContent!))
  expect(box().value).toBe('')
  expect(server.calls.find(c => c.path === '/api/chat')!.body).toMatchObject({ sessionId: id, message: 'Hi there', suggestions: true })
})

it('gives the message back when the server refuses it', async () => {
  const server = await show()
  const real = server.fetch
  globalThis.fetch = ((path: string, init: RequestInit) => path === '/api/chat' ? Response.json({ error: 'No AI account yet.' }, { status: 400 }) : real(path, init)) as typeof fetch
  await type(box(), 'Hi there')
  await click('Send')
  await until(() => box().value === 'Hi there')
  expect(page.querySelector('[data-transcript]')!.textContent).not.toContain('Hi there')
})

it('queues a message during a reply and can take it back', async () => {
  await show({ pace: 60, reply: () => ({ text: 'word '.repeat(300) }) })
  await type(box(), 'First')
  await click('Send')
  await click('Stop', await until(() => page))
  await until(() => find('Send'))
  await type(box(), 'Again')
  await click('Send')
  await until(() => find('Stop'))
  expect(box().getAttribute('placeholder')).toBe('Message Atlas... (sends when it finishes)')
  await type(box(), 'Second')
  await click('Queue')
  await until(() => page.textContent!.includes('Second'))
  await click('Remove queued message')
  await until(() => !page.textContent!.includes('Second'))
})

const tasks = (...done: ('completed' | 'in_progress' | 'pending')[]) => ({ id: 'plan', kind: 'plan' as const, label: 'Tasks', status: 'running' as const,
  plan: done.map((status, i) => ({ text: `Task ${i + 1}`, status })) })
const card = () => page.querySelector('section[aria-label=Tasks]')

it('keeps one task list up to date and folds it above the answer', async () => {
  await show({ pace: 40, reply: () => ({ text: 'All set.', steps: [tasks('in_progress', 'pending'), { label: 'Read a file', tool: 'read_file' }, tasks('completed', 'in_progress'), tasks('completed', 'completed')] }) })
  await type(box(), 'Plan it')
  await click('Send')
  await until(() => card()?.textContent?.includes('0/2'))
  expect(card()!.querySelector('[aria-current=step]')!.textContent).toBe('In progress: Task 1')
  await until(() => card()?.textContent?.includes('1/2'))
  expect(page.querySelectorAll('section[aria-label=Tasks]')).toHaveLength(1)
  await until(() => card()?.textContent === 'Tasks2/2')
  expect(page.textContent!.indexOf('2/2')).toBeLessThan(page.textContent!.indexOf('All set.'))
  act(() => card()!.querySelector('button')!.click())
  expect(card()!.textContent).toContain('Done: Task 2')
})

const transcript = () => page.querySelector<HTMLElement>('[data-transcript]')!
const read = (detail: string) => ({ label: 'Read a file', tool: 'read_file', detail })
const steps = [tasks('in_progress', 'pending'), { say: 'First the orders. ', ...read('a.csv') }, ...'bcdefg'.split('').map(n => read(n + '.csv')),
  { say: 'Now the reviews. ', label: 'Searched the web', tool: 'web_search', detail: 'Harlow' }]

it('shows the steps it is on beside the task list, and folds them once it moves on', async () => {
  await show({ pace: 60, reply: () => ({ text: 'word '.repeat(12), steps }) })
  await type(box(), 'Plan it')
  await click('Send')
  await until(() => transcript().textContent!.includes('a.csv'))
  expect(card()!.querySelector('button svg.animate-spin')).toBeNull()
  await until(() => transcript().textContent!.includes('g.csv'))
  expect(transcript().textContent).toMatch(/Show 3 earlier calls.*d\.csv.*g\.csv/)
  expect(transcript().textContent).not.toContain('a.csv')
  // The words that follow don't fold it; the next step does.
  await until(() => transcript().textContent!.includes('Now the'))
  expect(transcript().textContent).toContain('g.csv')
  await until(() => transcript().textContent!.includes('Harlow'))
  expect(transcript().textContent).toContain('Read files · 7')
  expect(transcript().textContent).not.toContain('g.csv')
  await until(() => transcript().textContent!.includes('word'))
  expect(transcript().textContent).toContain('Harlow')
  expect(transcript().textContent).toContain('Working')
  await until(() => !find('Stop'))
  expect(transcript().textContent).not.toContain('Harlow')
})

it('leaves steps open that were opened by hand', async () => {
  await show({ pace: 60, reply: () => ({ text: 'word '.repeat(12), steps }) })
  await type(box(), 'Plan it')
  await click('Send')
  await click(await until(() => find('Show 3 earlier calls')) as HTMLElement)
  await until(() => transcript().textContent!.includes('Harlow'))
  expect(transcript().textContent).toMatch(/a\.csv.*g\.csv/)
})

it('folds nothing while the reader is scrolled up', async () => {
  await show({ pace: 60, reply: () => ({ text: 'word '.repeat(20), steps }) })
  await type(box(), 'Plan it')
  await click('Send')
  await until(() => transcript().textContent!.includes('g.csv'))
  const height = Object.defineProperties(transcript(), { scrollHeight: { value: 2000, configurable: true }, clientHeight: { value: 500, configurable: true } })
  const scrollTo = (top: number) => act(async () => { height.scrollTop = top; height.dispatchEvent(new Event('scroll', { bubbles: true })) })
  await scrollTo(1500)
  await scrollTo(300)
  await until(() => transcript().textContent!.includes('Harlow'))
  expect(transcript().textContent).toContain('g.csv')
  await scrollTo(1500)
  await until(() => transcript().textContent!.includes('Read files · 7'))
})

it('holds the task list above a question that waits', async () => {
  await show({ reply: () => ({ text: 'Friday it is.', steps: [tasks('completed', 'in_progress')], ask: { kind: 'question', label: 'Which day?', choices: ['Friday'] } }) })
  await type(box(), 'Plan it')
  await click('Send')
  await until(() => page.textContent!.includes('Which day?'))
  expect(card()!.querySelector('[aria-current=step]')!.textContent).toBe('Waiting for you: Task 2')
  expect(page.textContent!.indexOf('Task 2')).toBeLessThan(page.textContent!.indexOf('Which day?'))
})

it('asks for an approval in the reply and sends the answer', async () => {
  await show({ reply: () => ({ text: 'Done.', ask: { label: 'Run a command', detail: 'rm -r build', plain: 'It will delete files.' } }) })
  await type(box(), 'Clean up')
  await click('Send')
  await until(() => page.textContent!.includes('Atlas needs your OK'))
  expect(page.textContent).not.toContain('rm -r build')
  await click('Show the command')
  expect(page.textContent).toContain('rm -r build')
  expect(box().getAttribute('placeholder')).toBe('Message Atlas... (sends when it finishes)')
  await click('Allow once')
  await until(() => page.textContent!.includes('Done.'))
  expect(find('Allow once')).toBeUndefined()
  expect(page.textContent).toContain('Allowed once · It will delete files.')
  expect(page.textContent).not.toContain('rm -r build')
})

it('shows the command itself when plain words can’t tell all of it', async () => {
  await show({ reply: () => ({ text: 'Done.', ask: { label: 'Recursive delete', detail: 'rm a; frob', plain: 'It will delete files.', unclear: true } }) })
  await type(box(), 'Clean up')
  await click('Send')
  await until(() => page.textContent!.includes('Atlas needs your OK'))
  expect(page.textContent).toContain('rm a; frob')
  expect(page.textContent).toContain('Safety check: Recursive delete')
  await click('Deny')
  await until(() => page.textContent!.includes('Done.'))
  expect(page.textContent).not.toContain('rm a; frob')
})

it('takes what is typed as the answer to an open question', async () => {
  await show({ reply: () => ({ text: 'Done.', ask: { kind: 'question', label: 'Which sections?', choices: ['Decisions'] } }) })
  await type(box(), 'Sum it up')
  await click('Send')
  await until(() => box().getAttribute('placeholder') === 'Answer Atlas...')
  await type(box(), 'Decisions please')
  await click('Answer', composer())
  await until(() => page.textContent!.includes('You answered: Decisions please') && page.textContent!.includes('Done.'))
  expect(find('Remove queued message')).toBeUndefined()
  expect(box().value).toBe('')
})

it('says when the server is gone, instead of working on', async () => {
  await show({ pace: 5, reply: () => ({ text: 'word '.repeat(500) }) })
  await type(box(), 'Go')
  await click('Send')
  await until(() => page.textContent!.includes('word word'))
  globalThis.fetch = async () => { throw TypeError('Failed to fetch') }
  resetStoreForTests({ ...getState(), offline: true })
  await until(() => page.textContent!.includes('Connection lost. Your message may still be processing.'))
  expect(page.querySelector('[data-transcript]')!.textContent).toContain('Reconnecting…')
})

it('offers what to say next, unless that is turned off', async () => {
  const messages = [{ id: uuid(2), role: 'user' as const, at: 1, text: 'Hi' }, { id: uuid(3), role: 'assistant' as const, at: 2, text: 'Hello', suggestions: ['An old idea'] }]
  const server = await show({ chats: { default: [{ id, title: 'One', messages }] }, reply: () => ({ text: 'Hello again', suggestions: ['Tell me more'] }) })
  await until(() => page.textContent!.includes('Hello'))
  // It was for the moment that reply came in.
  expect(find('An old idea')).toBeFalsy()
  expect(box().placeholder).not.toContain('An old idea')
  await type(box(), 'Still there?')
  await click('Send')
  await until(() => find('Tell me more'))
  await click('Tell me more')
  await until(() => server.chats()[0].messages.length === 6)
  setEnabled('suggestions', false)
  await type(box(), 'Hm')
  await click('Send')
  await until(() => server.chats()[0].messages.length === 8)
  expect(server.calls.filter(c => c.path === '/api/chat').at(-1)!.body.suggestions).toBe(false)
})

it('offers the scripted chat only in the demo', async () => {
  const server = await show({ mode: 'replay' })
  await until(() => page.textContent!.includes('Try a scripted chat'))
  await click('Try a follow-up question')
  await until(() => server.chats()[0]?.messages.length === 2)
  expect(server.chats()[0].messages[0].text).toBe('/ask')
  unmount()
  await show()
  expect(page.textContent).not.toContain('Try a scripted chat')
  expect(find('Replay')).toBeUndefined()
})

it('keeps a private value out of the page and says what became of it', async () => {
  const server = await show({ reply: () => ({ text: 'Thanks.', ask: { kind: 'secret', label: 'Shop API key', detail: 'To read your orders.' } }) })
  await type(box(), 'Connect my shop')
  await click('Send')
  const field = await until(() => find('Shop API key')) as HTMLInputElement
  expect(field.type).toBe('password')
  await type(field, 'sk-very-private')
  await click('Save')
  await until(() => page.textContent!.includes('Thanks.'))
  expect(server.calls.find(c => c.path === '/api/respond')!.body.answer).toBe('sk-very-private')
  expect(page.innerHTML).not.toContain('sk-very-private')
  await type(box(), 'And again')
  await click('Send')
  await click('Decline')
  await until(() => server.calls.filter(c => c.path === '/api/respond').length === 2)
  expect(server.calls.filter(c => c.path === '/api/respond')[1].body).toMatchObject({ decline: true })
})

it('sends files that were picked, pasted or dropped, with or without words', async () => {
  const server = await show({ mode: 'managed' })
  await act(async () => { box().dispatchEvent(Object.assign(new Event('drop', { bubbles: true, cancelable: true }), { dataTransfer: { types: ['Files'], items: [], files: [new File(['a,b'], 'plan.csv')] } })) })
  await until(() => find('Remove plan.csv'))
  await act(async () => { box().dispatchEvent(Object.assign(new Event('paste', { bubbles: true, cancelable: true }), { clipboardData: { items: [{ kind: 'file', getAsFile: () => new File(['x'], 'image.png', { type: 'image/png' }) }] } })) })
  await until(() => composer().querySelectorAll('button[aria-label^=Remove]').length === 2)
  await until(() => !(find('Send') as HTMLButtonElement).disabled)
  await click('Send')
  await until(() => server.chats()[0]?.messages.length === 2)
  expect(server.chats()[0].messages[0]).toMatchObject({ text: '', files: [{ name: 'plan.csv' }, { name: expect.stringMatching(/\.png$/) }] })
  expect(find('Remove plan.csv')).toBeUndefined()
  await until(() => page.querySelector('[data-transcript]')!.textContent!.includes('plan.csv'))
})

it('says why a file was not taken', async () => {
  await show({ mode: 'managed' })
  const big = new File(['x'], 'film.mp4')
  Object.defineProperty(big, 'size', { value: 26 << 20 })
  await act(async () => { box().dispatchEvent(Object.assign(new Event('drop', { bubbles: true, cancelable: true }), { dataTransfer: { types: ['Files'], files: [big] } })) })
  await until(() => composer().querySelector('[title*="25"]'))
  expect(find('Send')).toMatchObject({ disabled: true })
})

it('lists commands after a slash, completes with Tab and answers in the page', async () => {
  const server = await show({ skills: [{ command: '/weekly-report', name: 'Weekly report', summary: 'Sums up a week', status: 'installed' }] })
  await until(() => server.calls.some(c => c.path === '/api/skills'))
  await type(box(), '/')
  await until(() => composer().textContent!.includes('/weekly-report'))
  await type(box(), '/hel')
  expect(composer().textContent).toContain('/help')
  expect(composer().textContent).not.toContain('/weekly-report')
  await press(box(), 'Tab')
  expect(box().value).toBe('/help ')
  await press(box(), 'Enter')
  await until(() => page.textContent!.includes('Available commands'))
  await type(box(), '/nope')
  await press(box(), 'Enter')
  await until(() => page.textContent!.includes('Unknown command /nope'))
  expect(server.calls.some(c => c.path === '/api/chat')).toBe(false)
  // A skill's own command is for the agent.
  await type(box(), '/weekly-report for May')
  await press(box(), 'Enter')
  await until(() => server.calls.some(c => c.path === '/api/chat' && c.body.message === '/weekly-report for May'))
})

const onClaude = { setup: { default: { provider: 'claude-plan', model: 'claude-opus-5-6' } }, plans: { 'claude-plan': { connected: true, plan: 'Max' } } }

it('says how much of the plan is left, or where that is shown', async () => {
  const server = await show({ mode: 'managed', settings: onClaude })
  await type(box(), '/usage')
  await press(box(), 'Enter')
  await until(() => page.textContent!.includes('Weekly: 82% left'))
  expect(server.calls.some(c => c.path === '/api/chat')).toBe(false)
  unmount(); stop()
  await show({ mode: 'managed' })
  await type(box(), '/usage')
  await press(box(), 'Enter')
  await until(() => page.querySelector('a[href="https://chatgpt.com/settings/usage"]'))
})

it('shows what is left of the plan next to the model, and every plan on a click', async () => {
  await show({ mode: 'managed', settings: onClaude })
  const pill = await until(() => find('82% left of your Claude plan'))
  expect(page.querySelector('[data-plan]')).toBeNull()
  await click(pill as HTMLElement)
  expect([...page.querySelectorAll('[data-plan] h3')].map(h => h.textContent)).toEqual(['ChatGPT', 'Claude'])
  expect(find('Open Usage')).toBeTruthy()
})

it('says next to the model that it runs on the ChatGPT plan', async () => {
  await show({ mode: 'managed' })
  await click(await until(() => find('Using ChatGPT plan')) as HTMLElement)
  expect((find('Manage usage') as HTMLAnchorElement).href).toBe('https://chatgpt.com/settings/usage')
  await click(find('Show it here') as HTMLElement)
  await until(() => find('Open ChatGPT Security Settings'))
})

it('shows what is left of the ChatGPT plan after its second sign-in', async () => {
  await show({ mode: 'managed', settings: { plans: { 'chatgpt-limits': { connected: true } } } })
  const pill = await until(() => find('59% left of your ChatGPT plan')) as HTMLElement
  expect(pill.textContent).toBe('Using ChatGPT plan · 59% left')
  await click(pill)
  expect([...page.querySelectorAll('[role=meter]')].map(m => m.getAttribute('aria-label'))).toEqual(['5-hour', 'Weekly'])
  expect((find('Manage usage') as HTMLAnchorElement).href).toBe('https://chatgpt.com/settings/usage')
  await type(box(), '/usage')
  await press(box(), 'Enter')
  await until(() => page.textContent!.includes('5-hour: 70% left'))
})

it('greys the first suggestion into the box for Tab, and walks back with Up', async () => {
  await show({ reply: () => ({ text: 'Hello', suggestions: ['Tell me more', 'Stop there'] }) })
  await type(box(), 'Hi there')
  await press(box(), 'Enter')
  await until(() => find('Stop there'))
  expect(box().placeholder).toContain('Tell me more')
  await press(box(), 'Tab')
  expect(box().value).toBe('Tell me more')
  await type(box(), 'half a tho')
  await press(box(), 'ArrowUp')
  expect(box().value).toBe('Hi there')
  await press(box(), 'ArrowDown')
  expect(box().value).toBe('half a tho')
})

it('shows a goal at work and stops it', async () => {
  const goal = { id: 'g', text: 'Edit every clip', state: 'active' as const, used: 3, max: 20 }
  const server = await show({ chats: { default: [{ id, title: 'One', goal, messages: [{ id: uuid(2), role: 'user', at: 1, text: '/goal Edit every clip' }] }] } })
  await until(() => page.textContent!.includes('3/20'))
  await click('Stop')
  await until(() => !page.textContent!.includes('3/20'))
  expect(server.calls.find(c => c.path === '/api/chat/goal')!.body).toEqual({ sessionId: id, stop: true })
})

it('puts what went wrong and its fix on top, and offers to go on after a cut', async () => {
  const messages = (code: string, fix?: string) => [{ id: uuid(2), role: 'user' as const, at: 1, text: 'Hi' },
    { id: uuid(3), role: 'assistant' as const, at: 2, text: 'Half', error: { code, message: 'The reply was cut off.', fix } }]
  await show({ chats: { default: [{ id, title: 'One', messages: messages('no_credits', 'Add credits first.') }] } })
  await until(() => banner().includes('Add credits first.'))
  await click('Dismiss')
  expect(banner()).toBe('')
  unmount(); stop()
  const server = await show({ chats: { default: [{ id, title: 'One', messages: messages('interrupted') }] } })
  await click('Continue')
  await until(() => server.calls.some(c => c.path === '/api/chat' && c.body.resume))
})

it('says when a reply that hit a limit goes on, and calls it off', async () => {
  const messages = [{ id: uuid(2), role: 'user' as const, at: 1, text: 'Hi' },
    { id: uuid(3), role: 'assistant' as const, at: 2, text: '', error: { code: 'subscription_limit', message: 'Your AI plan has hit its usage limit.', fix: 'Wait.' } }]
  const server = await show({ chats: { default: [{ id, title: 'One', messages, continuesAt: Date.now() + 36e5 }] } })
  await until(() => /Continues automatically at \d/.test(banner()))
  await click('Cancel')
  await until(() => !banner().includes('Continues automatically'))
  expect(banner()).toContain('usage limit')
  expect(server.calls.some(c => c.path === '/api/chat/stop')).toBe(true)
})
