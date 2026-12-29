// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { BrowserSetup, WorkspaceMenu, WorkspaceSwitcher, workspaceId } from './WorkspaceSwitcher'

let container: HTMLDivElement
let root: Root
const popup = vi.fn()

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('open', popup)
  HTMLDialogElement.prototype.showModal = function () { this.open = true }
  HTMLDialogElement.prototype.close = function () { this.open = false }
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

it('distinguishes on-device and provider workspaces without port heuristics', () => {
  expect(workspaceId({mode:'managed', onDevice:true})).toBe('local')
  expect(workspaceId({mode:'managed', onDevice:false})).toBe('live')
  expect(workspaceId({mode:'replay',onDevice:true})).toBe('replay')
  expect(workspaceId({mode:'external'})).toBe('external')
  const html = renderToStaticMarkup(<WorkspaceSwitcher mode="managed" onDevice/>)
  expect(html).toContain('Switch workspace, current workspace Local')
  expect(html).toContain('aria-expanded="false"')
  expect(html).not.toContain('azaris.ai')
})

it('only offers the three desktop modes, with separate user-initiated Cloud sign-in and upgrade links', () => {
  const menu = renderToStaticMarkup(<WorkspaceMenu current="live" onDismiss={vi.fn()} onChoose={vi.fn()}/>)
  expect(menu.match(/role="menuitemradio"/g)).toHaveLength(3)
  expect(menu.match(/aria-checked="true"/g)).toHaveLength(1)
  expect(menu).toMatch(/aria-checked="true"[^]*?<span>Live<\/span>/)
  expect(menu).not.toContain('External Hermes')
  expect(menu).toContain('href="https://azaris.ai/app" target="_blank" rel="noopener noreferrer"')
  expect(menu).toContain('href="https://azaris.ai/signup" target="_blank" rel="noopener noreferrer"')
  expect(menu).toContain('href="https://azaris.ai/app/settings#plan" target="_blank" rel="noopener noreferrer"')
  expect(menu).toContain('Paid plan for always-on agents')
  expect(menu).toContain('Hosted Stripe checkout')
  expect(menu).toContain('Signing in keeps your')
  expect(menu).toContain('memory, keys and chats on this device')
  expect(menu).not.toContain('Desktop beta')
})

it('shows only Cloud in the desktop workspace, with a way back from the demo', () => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Electron/44')
  const live = renderToStaticMarkup(<WorkspaceMenu current="live" onDismiss={vi.fn()} onChoose={vi.fn()}/>)
  expect(live).not.toContain('menuitemradio')
  expect(live).toContain('Azaris Cloud')
  const demo = renderToStaticMarkup(<WorkspaceMenu current="replay" onDismiss={vi.fn()} onChoose={vi.fn()}/>)
  expect(demo.match(/role="menuitemradio"/g)).toHaveLength(2)
  expect(demo).not.toContain('<span>Local</span>')
  expect(renderToStaticMarkup(<WorkspaceSwitcher mode="managed" onDevice={false}/>)).toContain('This computer')
})

it('identifies an external gateway without pretending it can be launched', () => {
  const html = renderToStaticMarkup(<WorkspaceMenu current="external" onDismiss={vi.fn()} onChoose={vi.fn()}/>)
  expect(html).toContain('External Hermes')
  expect(html.match(/role="menuitemradio"/g)).toHaveLength(4)
})

it.each([['local',3211],['live',3210],['replay',3210]] as const)('explains browser startup for %s', (target,port) => {
  const html = renderToStaticMarkup(<BrowserSetup target={target} back={vi.fn()}/>)
  expect(html).toContain('make ' + target)
  expect(html).toContain('href="http://127.0.0.1:' + port + '"')
  expect(html.includes('stops the other workspace')).toBe(target !== 'local')
})

it.each([
  ['Azaris Cloud', 'app'],
  ['Sign in', 'signin'],
  ['Sign up', 'signup'],
  ['See plans & billing', 'upgrade'],
] as const)('routes %s to /__azaris/cloud/%s on explicit click in Electron after showing beta notice', (label, intent) => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Azaris Electron/44.5.1')
  act(() => root.render(<WorkspaceSwitcher mode="managed" onDevice/>))
  expect(popup).not.toHaveBeenCalled()

  act(() => { container.querySelector<HTMLButtonElement>('.fr-footer-row')!.click() })
  const dialog = document.querySelector('dialog')!
  expect(dialog.textContent).toContain('Desktop beta')
  expect(popup).not.toHaveBeenCalled()

  const link = [...dialog.querySelectorAll('a')].find(a => a.textContent?.includes(label))!
  const event = new MouseEvent('click', { bubbles: true, cancelable: true })
  act(() => { link.dispatchEvent(event) })

  expect(event.defaultPrevented).toBe(true)
  expect(popup).toHaveBeenCalledExactlyOnceWith(`/__azaris/cloud/${intent}`, '_blank', 'noopener,noreferrer')
  expect(document.querySelector('dialog')).toBeNull()
})

it('uses normal hosted links in browser switcher without calling window.open', () => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 Chrome/135.0.0.0')
  act(() => root.render(<WorkspaceSwitcher mode="replay"/>))
  act(() => { container.querySelector<HTMLButtonElement>('.fr-footer-row')!.click() })
  const dialog = document.querySelector('dialog')!
  expect(dialog.textContent).not.toContain('Desktop beta')

  const link = dialog.querySelector<HTMLAnchorElement>('a[href="https://azaris.ai/signup"]')!
  const event = new MouseEvent('click', { bubbles: true, cancelable: true })
  act(() => { link.dispatchEvent(event) })

  expect(event.defaultPrevented).toBe(false)
  expect(popup).not.toHaveBeenCalled()
})
