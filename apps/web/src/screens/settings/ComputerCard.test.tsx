// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { MacView } from '@/lib/mac-view'
import type { Desktop, MacOff } from '../../app/desktop'
import { navigate } from '../../app/router'
import { startStore } from '../../app/store'
import { Frame } from '../../frame/Frame'
import { click, find, render, start, stop, unmount, until } from '../../mock/testing'

const view: MacView = {
  paired: true, accountEmail: null, status: 'Connected', paused: false, roots: [{ path: '~/Desktop', missing: false }],
  readFiles: false, changeFiles: false, chrome: false, agentChrome: false, agentChromeStatus: null, extensionConnected: false,
  browserService: false, chromeAvailable: false, screen: false, macApps: false, messages: true, terminal: false, autoSend: [],
  rules: [], launchAtLogin: false, launchAtLoginSupported: true,
}
const text = () => document.body.textContent ?? ''
const card = () => document.getElementById('account-panel-computer')?.textContent ?? ''
const flip = (label: string) => document.querySelector<HTMLElement>(`[role=switch][aria-label="${label}"]`)!

async function open(mac?: Partial<NonNullable<Desktop['mac']>>) {
  start()
  localStorage.setItem('azaris.community.onboarding', '{"step":"done"}')
  if (mac) window.azarisDesktop = {
    updates: { get: async () => ({ kind: 'none' }), onChange: () => () => {}, install: async () => false },
    notifications: { show: async () => true, onClick: () => () => {}, setBadge: async () => {} },
    mac: { onChange: () => () => {}, ...mac } as NonNullable<Desktop['mac']>,
  }
  navigate('/app/settings#computer', { replace: true })
  await startStore('default')
  render(<Frame/>)
}
beforeEach(() => { delete window.azarisDesktop })
afterEach(() => { unmount(); stop(); delete window.azarisDesktop })

it('says where to choose in a browser', async () => {
  await open()
  await until(() => text().includes('Open this workspace in the Azaris app on your Mac'))
  expect(find('Turn on')).toBeUndefined()
})

it('is off until the owner says yes in the app’s own dialog', async () => {
  let now: MacView | MacOff = { off: true }
  const answers: (MacView | MacOff)[] = [{ off: true }, view]
  const turnOn = vi.fn(async () => (now = answers.shift()!))
  await open({ get: async () => now, turnOn })
  await until(() => find('Turn on'))
  expect(text()).not.toContain('What they can do')
  await click('Turn on') // Cancel
  expect(find('Turn on')).toBeDefined()
  await click('Turn on')
  await until(() => text().includes('What they can do'))
  expect(turnOn).toHaveBeenCalledTimes(2)
  expect(card()).toContain('This Mac')
  expect(card()).not.toMatch(/Local plan|phone|Azaris Desktop|account/i)
})

it('sends each switch to the app and shows its answer', async () => {
  const update = vi.fn(async (patch: object) => ({ ...view, ...patch }))
  const setAutoSend = vi.fn(async () => ({ ...view, autoSend: ['default'] }))
  await open({ get: async () => view, update, setAutoSend })
  await until(() => flip('Files'))
  await click(flip('Files'))
  expect(update).toHaveBeenCalledWith({ readFiles: true })
  await until(() => text().includes('Look and change'))
  await click(document.querySelector<HTMLElement>('[aria-label$="sends texts without asking"]')!)
  expect(setAutoSend).toHaveBeenCalledWith('default', expect.any(String), true)
})

it('turns on a Chrome of their own when the extension isn’t there', async () => {
  const chrome = { ...view, browserService: true, chromeInstalled: true }
  const update = vi.fn(async (patch: object) => ({ ...chrome, ...patch, chromeAvailable: true })), addChromeExtension = vi.fn(async () => true)
  await open({ get: async () => chrome, update, addChromeExtension })
  await until(() => flip('Websites'))
  await click(flip('Websites'))
  expect(update).toHaveBeenCalledWith({ chrome: true, agentChrome: true })
  await click('Add to Chrome')
  expect(addChromeExtension).toHaveBeenCalled()
})

it('says to reopen the app when it could not start', async () => {
  await open({ get: async () => ({ off: true, reason: 'restart' }) })
  await until(() => text().includes('Quit Azaris and open it again'))
  expect(find('Turn on')).toBeUndefined()
})

it('waits for the app to connect, and follows it', async () => {
  const listeners = new Set<(view: MacView | MacOff) => void>()
  const say = (view: MacView | MacOff) => listeners.forEach(listener => listener(view))
  await open({ get: async () => ({ off: true, reason: 'connecting' }), onChange: listener => { listeners.add(listener); return () => { listeners.delete(listener) } } })
  await until(() => text().includes('Connecting to this Mac'))
  expect(find('Turn on')).toBeUndefined()
  window.azarisDesktop!.mac!.get = async () => view
  say(view)
  await until(() => text().includes('What they can do'))
  say({ off: true, reason: 'connecting' })
  await until(() => text().includes('Connecting to this Mac'))
  expect(text()).not.toContain('What they can do')
})
