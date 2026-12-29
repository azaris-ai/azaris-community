// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, expect, it } from 'vitest'
import { click, find, page, press, render, setWidth, start, stop, unmount, until } from '../../mock/testing'
import { showBrowser } from '../../app/browserDock'
import { getRoute } from '../../app/router'
import { getState, startStore } from '../../app/store'
import { syncPrefs } from '../../app/workspacePrefs'
import { Frame } from '../../frame/Frame'
import { sampleData, type MockOptions } from '../../mock/server'

let server: ReturnType<typeof start>
const show = [
  { type: 'frame', data: 'AAAA', width: 1280, height: 800 },
  { type: 'tabs', tabs: [{ id: 'a', title: 'Seeds', url: 'https://seeds.example/', active: true }, { id: 'b', title: '', url: 'about:blank' }], following: true },
] satisfies NonNullable<NonNullable<MockOptions['runtime']>[string]['browser']>['show']

async function open(path = '/app/chat/default?panel=browser', options: MockOptions = {}, width: 'wide' | 'phone' = 'wide') {
  server = start({ mode: 'managed', ...sampleData(), runtime: { default: { browser: { show } } }, ...options })
  localStorage.setItem('azaris.community.onboarding', '{"step":"done"}')
  setWidth(width)
  window.history.replaceState(null, '', path)
  window.dispatchEvent(new PopStateEvent('popstate'))
  await startStore(getRoute().agent)
  await syncPrefs()
  render(<Frame/>)
  await until(() => getState().chats.default)
}
const dock = () => page.querySelector<HTMLElement>('[aria-label="Browser"]')
const stage = () => until(() => page.querySelector<HTMLElement>('[role=application]'))
const heard = () => server.browsers.get('default')!.heard
const say = (message: Parameters<NonNullable<ReturnType<typeof server.browsers.get>>['send']>[0]) => act(async () => server.browsers.get('default')!.send(message))

afterEach(() => { unmount(); showBrowser('default', false); stop() })

it('opens from the globe, shows the page and passes on what is done to it', async () => {
  await open('/app/chat/default')
  expect(dock()).toBeNull()
  await click(await until(() => page.querySelector<HTMLElement>('[title="Open browser"]')))
  const view = await stage()
  await until(() => find('Seeds'))
  expect(page.querySelector<HTMLInputElement>('[aria-label=Address]')!.value).toBe('https://seeds.example/')
  await press(view, 'x')
  await click('New tab', page.querySelector('[role=tablist]')!)
  await click('Reload')
  await until(() => heard().length > 2)
  expect(heard()).toEqual([expect.objectContaining({ type: 'key', text: 'x' }), { type: 'tab', id: 'b' }, { type: 'nav', action: 'reload' }])
  await click('Close browser')
  expect(dock()).toBeNull()
  await until(() => !server.browsers.size)
})

it('asks the owner what a page asks, and draws its lists', async () => {
  await open()
  await stage()
  expect(window.location.search).not.toContain('panel')
  await say({ type: 'dialog', kind: 'confirm', message: 'Leave?' })
  await click('OK')
  await say({ type: 'select', index: 1, options: [{ label: 'One', disabled: true }, { label: 'Two' }, { label: 'Three' }] })
  await click('Three')
  await until(() => heard().length > 1)
  expect(heard()).toEqual([{ type: 'dialog', ok: true, text: '' }, { type: 'select', index: 2 }])
})

it('says when it closed and opens it again', async () => {
  await open()
  await stage()
  await say({ type: 'closed' })
  await until(() => dock()!.textContent!.includes('The browser closed.'))
  await click('Open again')
  await stage()
})

it('covers a phone, and says why there is none', async () => {
  await open('/app/chat/default?panel=browser', { runtime: { default: { browser: { available: false, reason: 'The computer is off.' } } } }, 'phone')
  await until(() => dock()?.textContent!.includes('The computer is off.'))
  expect(dock()!.className).toContain('fixed')
})
