import './width'
import type { ReactNode } from 'react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { vi } from 'vitest'
import { forgetSessionsForTests } from '../app/conversation'
import { resetNotificationsForTests } from '../app/notifications'
import { forgetOpenChatsForTests } from '../app/openChat'
import { openOverlay } from '../app/overlays'
import { resetCountForTests } from '../app/count'
import { resetOwnerForTests } from '../app/owner'
import { queryClient } from '../app/queryClient'
import { resetStoreForTests } from '../app/store'
import { resetVoiceForTests } from '../app/voice/voice'
import { forgetWelcomesForTests } from '../app/welcome'
import { resetPrefsForTests } from '../app/workspacePrefs'
import { forgetSwitchesForTests } from '../host/lib/api'
import { createMock, type MockOptions } from './server'
import { setWidth } from './width'

export { setWidth }

// What a jsdom test needs to run pages against the mock server.

/** A fresh browser and a fresh server. */
export function start(options?: MockOptions) {
  const server = createMock(options)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('fetch', server.fetch)
  Element.prototype.scrollBy ??= () => {}
  Element.prototype.scrollIntoView ??= () => {}
  HTMLDialogElement.prototype.showModal = function () { this.open = true }
  HTMLDialogElement.prototype.close = function () { this.open = false }
  setWidth('wide')
  localStorage.clear()
  sessionStorage.clear()
  resetStoreForTests()
  resetPrefsForTests()
  resetNotificationsForTests()
  forgetSessionsForTests()
  forgetOpenChatsForTests()
  forgetWelcomesForTests()
  resetOwnerForTests()
  resetCountForTests()
  resetVoiceForTests()
  forgetSwitchesForTests()
  queryClient.clear()
  openOverlay()
  return server
}

export function stop() {
  resetStoreForTests()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
}

// The first page of a file has to be compiled first.
vi.setConfig({ testTimeout: 20_000 })

let root: Root | undefined
export let page: HTMLElement

export function render(node: ReactNode) {
  page = document.body.appendChild(document.createElement('div'))
  root = createRoot(page)
  act(() => root!.render(node))
}

export function unmount() {
  act(() => root?.unmount())
  root = undefined
  document.body.replaceChildren()
}

/** Wait until something is true, letting the page catch up in between.
 * The limit is long because a screen loads when it is first shown, which takes
 * seconds on a busy computer. */
export async function until<T>(check: () => T, wait = 20_000): Promise<NonNullable<T>> {
  const end = Date.now() + wait
  while (true) {
    const value = check()
    if (value) return value as NonNullable<T>
    if (Date.now() > end) throw Error('Timed out waiting for ' + check)
    await act(() => new Promise(resolve => setTimeout(resolve, 5)))
  }
}

const named = (el: Element) => (el.getAttribute('aria-label') ?? el.textContent ?? '').trim()

/** The button, link, field or menu item with this name. */
export function find(name: string | RegExp, within: ParentNode = document) {
  return [...within.querySelectorAll<HTMLElement>('button, a, input, textarea, [role=menuitem]')]
    .find(el => typeof name === 'string' ? named(el) === name : name.test(named(el)))
}

export async function click(name: string | RegExp | HTMLElement, within?: ParentNode) {
  const el = typeof name === 'object' && 'click' in name ? name : await until(() => find(name as string, within))
  await act(async () => el.click())
}

export async function rightClick(el: Element) {
  await act(async () => { el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 40, clientY: 40 })) })
}

export async function type(el: HTMLElement, value: string) {
  const own = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  await act(async () => {
    Object.getOwnPropertyDescriptor(own, 'value')!.set!.call(el, value)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

export async function press(el: Element, key: string) {
  await act(async () => { el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })) })
}
