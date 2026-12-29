// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { click, page, render, start, stop, unmount, until } from '../../mock/testing'
import { resetStoreForTests } from '../../app/store'
import type { Session } from '../activity/sessions'
import { Usage } from './Usage'

afterEach(() => { unmount(); stop() })

const now = Date.now()
const session = (from: Partial<Session>): Session => ({ id: 'a', source: 'web', title: '', startedAt: now, activeAt: now, input: 0, output: 0, cost: null, ...from })
const sessions = [
  session({ id: 'a', title: 'Sync notes', model: 'gpt-6-luna', input: 900, output: 100, cost: 0.02 }),
  session({ id: 'b', source: 'subagent', parent: 'a', title: 'Read', model: 'gpt-6-luna', input: 400, output: 100, cost: 0.01, activeAt: now - 1 }),
  session({ id: 'c', source: 'telegram', title: 'Hello', activeAt: now - 2 }),
  session({ id: 'd', source: 'routine', routine: 'Briefing', title: 'Briefing', activeAt: now - 3, input: 50 }),
  session({ id: 'e', source: 'draft', title: 'A draft', activeAt: now - 4, input: 50 }),
]

describe('the usage page', () => {
  it('shows tokens, not dollars, for a plan that isn’t signed in here', async () => {
    start({ runtime: { default: { sessions, plan: true } }, settings: { plans: { chatgpt: { connected: false } } } })
    render(<Usage agent="default" name="Atlas" replay={false}/>)
    await until(() => page.textContent!.includes('By model'))
    expect(page.textContent).not.toContain('Avg / session')
    expect(page.textContent).not.toContain('$')
  })

  it('names each channel, and each routine by its own name', async () => {
    start({ runtime: { default: { sessions, plan: true } }, settings: { plans: { chatgpt: { connected: false } } } })
    render(<Usage agent="default" name="Atlas"/>)
    await until(() => page.textContent!.includes('By channel'))
    expect(page.textContent).toContain('Scheduled · Briefing1 run')
    expect(page.textContent).toContain('Sub-agent1 session')
    expect(page.textContent).not.toContain('A draft')
  })

  it('shows what is left of each plan', async () => {
    const at = Date.now()
    const reset = (hours: number) => new Date(at + hours * 3_600_000).toISOString()
    start({
      runtime: { default: { sessions, plan: true } },
      settings: {
        usage: { checked: 0, windows: [{ label: 'Weekly', used: 100, reset: reset(101), minutes: 10080 }] },
        plans: { 'claude-plan': { connected: true, mark: 'c', plan: 'Max' }, supergrok: { connected: true, account: 'a@example.com' } },
      },
    })
    render(<Usage agent="default" name="Atlas"/>)
    await until(() => page.querySelector('[role=meter]'))
    expect([...page.querySelectorAll('h3')].map(h => h.textContent)).toEqual(['ChatGPT', 'Claude', 'Grok'])
    const [chatgpt, claude, grok] = page.querySelectorAll('[data-plan]')
    expect(chatgpt.querySelector('[role=meter]')).toBeNull()
    expect(chatgpt.querySelector('a')!.href).toBe('https://chatgpt.com/settings/usage')
    expect(claude.textContent).toContain('Max')
    expect(claude.textContent).toContain('Weekly0%4d 5h')
    expect(grok.querySelector('a')!.href).toBe('https://grok.com/dashboard')
    // Its model costs nothing extra, so there is nothing to add up.
    expect(page.textContent).not.toContain('By model')
  })

  it('signs in for the limits of the ChatGPT plan, and spends a saved reset', async () => {
    const server = start({ settings: { chatgptUsage: { windows: [{ label: 'Weekly', used: 100, minutes: 10080 }], banked: 2 } } })
    const text = () => document.body.textContent!
    const button = (name: string) => until(() => [...document.querySelectorAll<HTMLElement>('button, a')].find(b => b.textContent === name))
    const asked = () => server.calls.filter(c => c.path === '/api/subscriptions/chatgpt-limits' && c.body).map(c => c.body.action)
    render(<Usage agent="default" name="Atlas"/>)
    await click(await button('Show it here'))
    expect(asked()).toEqual([]) // OpenAI's page would turn a code down
    await click(await button('Open ChatGPT Security Settings'))
    await until(() => text().includes('ABCD-12345'))
    server.settings.approve('chatgpt-limits')
    await until(() => text().includes('Weekly0%'), 8000)
    expect(document.querySelector('[role=dialog]')).toBeNull()
    expect(text()).toContain('2 resets saved')
    await click(await button('Use a usage reset'))
    await until(() => text().includes('Weekly100%'))
    expect(text()).toContain('1 reset saved')
    expect(asked()).toEqual(['start', 'reset'])
  })

  it('says which agent uses most of a plan, once there are two', async () => {
    const agents = ['Atlas', 'Nova', 'Wren'].map((name, i) => ({ id: i ? String(i).repeat(32) : 'default', name, color: '#3868ee' }))
    const used = {
      plans: [
        { provider: 'chatgpt', agents: [{ id: agents[1].id, name: 'Nova', tokens: 1_200_000, chats: 14, share: 0.996 }, { id: 'default', name: 'Atlas', tokens: 900, chats: 1, share: 0.004 }] },
        { provider: 'supergrok', agents: [{ id: 'default', name: 'Atlas', tokens: 5, chats: 1, share: 1 }] }, // signed out since
      ], missing: ['Wren', 'Ada', 'Bo', 'Cy', 'Di'],
    }
    const show = () => render(<Usage agent="default" name="Atlas"/>)
    start({ agents, used, runtime: { default: { plan: true } } })
    show()
    await until(() => page.textContent!.includes('Who used'))
    expect([...page.querySelectorAll('h2')].map(h => h.textContent)).toEqual(['Who used ChatGPT · last 7 days'])
    expect([...page.querySelectorAll('li')].map(li => li.textContent)).toEqual(['Nova14 chats · 1.2M tokens>99%', 'Atlas1 chat · 900 tokens<1%'])
    expect(page.textContent).toContain('Wren, Ada, Bo and 2 more can’t be counted right now')
    unmount(); stop()
    // Nobody could be counted: nothing to say.
    const server = start({ agents, used: { ...used, plans: [] }, runtime: { default: { plan: true } } })
    show()
    await until(() => page.querySelector('[data-plan]') && server.calls.some(c => c.path === '/api/usage/agents'))
    await new Promise(done => setTimeout(done, 50))
    expect(page.textContent).not.toContain('be counted right now')
    unmount(); stop()
    start({ agents: agents.slice(0, 1), used, runtime: { default: { plan: true } } })
    show()
    await until(() => page.querySelector('[data-plan]'))
    expect(page.textContent).not.toContain('Who used')
  })

  it('adds the cost for an agent that pays per token', async () => {
    start({ runtime: { default: { sessions, plan: false } } })
    render(<Usage agent="default" name="Atlas"/>)
    await until(() => page.textContent!.includes('Avg / session'))
    expect(page.querySelector('[data-plan]')).not.toBeNull()
  })
})
