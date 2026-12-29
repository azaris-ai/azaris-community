// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  CLOUD_URLS,
  CloudLink,
  CloudMenuSection,
  cloudDesktopPath,
  cloudImportAvailable,
  openCloudImport,
  type CloudIntent,
} from './CloudAccess'

let container: HTMLDivElement
let root: Root
const popup = vi.fn()

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('open', popup)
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

function dispatchClick(anchor: HTMLAnchorElement) {
  const event = new MouseEvent('click', { bubbles: true, cancelable: true })
  act(() => { anchor.dispatchEvent(event) })
  return event
}

describe('CloudAccess links and intent handling', () => {
  const cases: readonly [CloudIntent, string][] = [
    ['app', 'https://azaris.ai/app'],
    ['signin', 'https://azaris.ai/app'],
    ['signup', 'https://azaris.ai/signup'],
    ['upgrade', 'https://azaris.ai/app/settings#plan'],
  ]

  it.each(cases)('uses normal hosted anchor for %s in browser without calling window.open', (intent, href) => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 Chrome/135.0.0.0')
    const onOpen = vi.fn()
    act(() => root.render(<CloudLink intent={intent} onOpen={onOpen}>Open</CloudLink>))

    const link = container.querySelector('a')!
    expect(link.getAttribute('href')).toBe(href)
    expect(link.getAttribute('target')).toBe('_blank')
    expect(link.getAttribute('rel')).toBe('noopener noreferrer')
    expect(href).not.toContain('?')

    const event = dispatchClick(link)
    expect(event.defaultPrevented).toBe(false)
    expect(popup).not.toHaveBeenCalled()
    expect(onOpen).toHaveBeenCalledOnce()
  })

  it.each(cases)('routes %s to /__azaris/cloud/%s only on explicit click in Electron', (intent, href) => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Azaris Electron/44.5.1')
    const onOpen = vi.fn()
    act(() => root.render(<CloudLink intent={intent} onOpen={onOpen}>Open</CloudLink>))

    // No automatic window.open on mount or render.
    expect(popup).not.toHaveBeenCalled()

    const link = container.querySelector('a')!
    expect(link.getAttribute('href')).toBe(href)
    expect(link.getAttribute('target')).toBe('_blank')
    expect(link.getAttribute('rel')).toBe('noopener noreferrer')

    const event = dispatchClick(link)
    expect(event.defaultPrevented).toBe(true)
    expect(popup).toHaveBeenCalledExactlyOnceWith(
      `/__azaris/cloud/${intent}`,
      '_blank',
      'noopener,noreferrer',
    )
    expect(onOpen).toHaveBeenCalledOnce()
  })

  it('opens only a fixed beta import screen without a profile, token or local path', () => {
    const ua = vi.spyOn(navigator, 'userAgent', 'get')
    ua.mockReturnValue('Mozilla/5.0')
    openCloudImport()
    expect(popup).toHaveBeenCalledWith('https://beta.azaris.ai/app/import-community', '_blank', 'noopener,noreferrer')
    ua.mockReturnValue('Electron/44')
    openCloudImport()
    expect(popup).toHaveBeenLastCalledWith('/__azaris/cloud/import', '_blank', 'noopener,noreferrer')
  })

  it('rejects invalid desktop cloud intents', () => {
    expect(cloudDesktopPath('app')).toBe('/__azaris/cloud/app')
    expect(cloudDesktopPath('signin')).toBe('/__azaris/cloud/signin')
    expect(cloudDesktopPath('signup')).toBe('/__azaris/cloud/signup')
    expect(cloudDesktopPath('upgrade')).toBe('/__azaris/cloud/upgrade')
    expect(() => cloudDesktopPath('checkout' as CloudIntent)).toThrow()
    expect(() => cloudDesktopPath('app?email=a@b.c' as CloudIntent)).toThrow()
    expect(Object.keys(CLOUD_URLS).sort()).toEqual(['app', 'import', 'signin', 'signup', 'upgrade'])
  })
})

describe('CloudMenuSection', () => {
  it('shows desktop beta notice before opening only in Electron', () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 Safari/605.1.15')
    act(() => root.render(<CloudMenuSection onDismiss={vi.fn()}/>))
    expect(container.textContent).not.toContain('Desktop beta')
    expect(container.textContent).not.toContain('isolated')

    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Azaris Electron/44.5.1')
    act(() => root.render(<CloudMenuSection onDismiss={vi.fn()}/>))
    expect(popup).not.toHaveBeenCalled()
    expect(container.textContent).toContain('Desktop beta')
    expect(container.textContent).toContain('isolated')

    // Beta notice appears in DOM order before the Cloud anchors .
    const html = container.innerHTML
    expect(html.indexOf('Desktop beta')).toBeGreaterThan(-1)
    expect(html.indexOf('Desktop beta')).toBeLessThan(html.indexOf('href="https://azaris.ai/app"'))
  })

  it('drops beta wording and profile import in a production desktop build', () => {
    const ua = vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Electron/44 AzarisCloud/production')
    act(() => root.render(<CloudMenuSection onDismiss={vi.fn()}/>))
    expect(container.textContent?.toLowerCase()).not.toContain('beta')
    expect(cloudImportAvailable()).toBe(false)
    ua.mockReturnValue('Electron/44')
    expect(cloudImportAvailable()).toBe(true)
  })

  it('keeps copy truthful with no fake pricing, trial promises, migration, or checkout forms', () => {
    act(() => root.render(<CloudMenuSection onDismiss={vi.fn()}/>))
    const text = container.textContent ?? ''
    expect(text).toContain('always-on agents')
    expect(text).toContain('Sign in')
    expect(text).toContain('Sign up')
    expect(text).toContain('See plans & billing')
    expect(text).toContain('memory, keys and chats')
    expect(text).toContain('Hosted Stripe checkout')
    expect(text).not.toMatch(/\$\d/)
    expect(text.toLowerCase()).not.toContain('free trial')
    expect(text.toLowerCase()).not.toContain('migrat')
    expect(container.querySelector('form')).toBeNull()

    const links = [...container.querySelectorAll('a')]
    expect(links.length).toBe(4)
    for (const link of links) {
      const href = link.getAttribute('href') ?? ''
      expect(['https://azaris.ai/app', 'https://azaris.ai/signup', 'https://azaris.ai/app/settings#plan']).toContain(href)
      expect(link.getAttribute('target')).toBe('_blank')
      expect(link.getAttribute('rel')).toBe('noopener noreferrer')
      expect(href).not.toContain('?')
    }
  })

  it('works fully offline with zero network, storage, or automatic activity', () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Azaris Electron/44.5.1')
    const fetchSpy = vi.fn(() => Promise.reject(new Error('offline')))
    vi.stubGlobal('fetch', fetchSpy)
    const storageAccess = vi.fn(() => { throw new Error('storage blocked') })
    vi.stubGlobal('localStorage', { getItem: storageAccess, setItem: storageAccess, removeItem: storageAccess })

    act(() => root.render(<CloudMenuSection onDismiss={vi.fn()}/>))

    expect(fetchSpy).not.toHaveBeenCalled()
    expect(storageAccess).not.toHaveBeenCalled()
    expect(popup).not.toHaveBeenCalled()

    const upgradeLink = container.querySelector<HTMLAnchorElement>('a[href="https://azaris.ai/app/settings#plan"]')!
    const event = dispatchClick(upgradeLink)
    expect(event.defaultPrevented).toBe(true)
    expect(popup).toHaveBeenCalledExactlyOnceWith('/__azaris/cloud/upgrade', '_blank', 'noopener,noreferrer')
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(storageAccess).not.toHaveBeenCalled()
  })

  it('includes dark mode and reduced motion styles in CloudAccess.css', () => {
    const css = readFileSync(join(__dirname, 'CloudAccess.css'), 'utf8')
    expect(css).toContain('.dark ')
    expect(css).toContain('prefers-reduced-motion: reduce')
  })
})
