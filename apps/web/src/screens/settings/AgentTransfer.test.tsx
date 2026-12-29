// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MAX_TRANSFER_BYTES, parseAgentTransfer } from '@azaris/ui/agent-transfer'

const { agentFetchMock } = vi.hoisted(() => ({
  agentFetchMock: vi.fn(),
}))

vi.mock('../../api/client', () => ({
  agentFetch: (...args: unknown[]) => agentFetchMock(...args),
}))

import { AgentTransferPanel } from './AgentTransfer'

type Deferred<T> = {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (reason?: unknown) => void
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

function setInputValue(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = el instanceof HTMLTextAreaElement
    ? HTMLTextAreaElement.prototype
    : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
  act(() => {
    setter?.call(el, value)
    el.dispatchEvent(new Event('input', { bubbles: true }))
    el.dispatchEvent(new Event('change', { bubbles: true }))
  })
}

function clickEl(el: HTMLElement) {
  act(() => {
    el.click()
  })
}

async function flushMicrotasks() {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
}

function findCheckboxByLabel(container: HTMLElement, text: string): HTMLInputElement {
  const labels = [...container.querySelectorAll('label')]
  const match = labels.find(label => label.textContent?.includes(text))
  const input = match?.querySelector<HTMLInputElement>('input[type="checkbox"]')
  if (!input) throw new Error(`Checkbox not found for label: ${text}`)
  return input
}

function findButtonByText(container: HTMLElement, text: string): HTMLButtonElement {
  const buttons = [...container.querySelectorAll('button')]
  const match = buttons.find(btn => btn.textContent?.includes(text))
  if (!match) throw new Error(`Button not found: ${text}`)
  return match
}

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  agentFetchMock.mockReset()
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

describe('AgentTransferPanel', () => {
  const atlas = { id: 'default', name: 'Atlas', color: '#3868EE' }
  const scout = { id: 'ops', name: 'Scout', color: '#139C79' }

  it('defaults to name and color only, with disclosures, zero network/storage/logs, and no auto-import', () => {
    const fetchSpy = vi.fn(() => Promise.reject(new Error('unexpected raw fetch')))
    vi.stubGlobal('fetch', fetchSpy)
    const storageAccess = vi.fn(() => { throw new Error('storage forbidden') })
    vi.stubGlobal('localStorage', { getItem: storageAccess, setItem: storageAccess, removeItem: storageAccess })
    vi.stubGlobal('sessionStorage', { getItem: storageAccess, setItem: storageAccess, removeItem: storageAccess })
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const openSpy = vi.fn()
    vi.stubGlobal('open', openSpy)
    const onImport = vi.fn()

    act(() => root.render(<AgentTransferPanel agent={atlas} onImport={onImport} />))

    const nameInput = container.querySelector<HTMLInputElement>('input[type="text"]')!
    expect(nameInput.value).toBe('Atlas')
    expect(container.textContent).toContain('#3868ee')

    const soulToggle = findCheckboxByLabel(container, 'Include SOUL.md')
    const hermesToggle = findCheckboxByLabel(container, 'Include HERMES.md')
    const consentBox = findCheckboxByLabel(container, 'I have reviewed the fields above')
    const downloadBtn = findButtonByText(container, 'Download azaris-agent.json')

    expect(soulToggle.checked).toBe(false)
    expect(hermesToggle.checked).toBe(false)
    expect(consentBox.checked).toBe(false)
    expect(downloadBtn.disabled).toBe(true)
    expect(container.querySelectorAll('textarea').length).toBe(0)
    expect(container.textContent).not.toContain('Open Cloud import (beta)')

    const text = (container.textContent ?? '').toLowerCase()
    expect(text).toContain('plain text')
    expect(text).toContain('review')
    expect(text).toContain('local')
    expect(text).toContain('stays on this device')
    expect(text).toContain('automatically')
    expect(text).toContain('memory')
    expect(text).toContain('notebooks')
    expect(text).toContain('chats')
    expect(text).toContain('credentials')
    expect(text).toContain('tools')
    expect(text).toContain('documents')

    expect(agentFetchMock).not.toHaveBeenCalled()
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(storageAccess).not.toHaveBeenCalled()
    expect(openSpy).not.toHaveBeenCalled()
    expect(onImport).not.toHaveBeenCalled()
    expect(logSpy).not.toHaveBeenCalled()
    expect(warnSpy).not.toHaveBeenCalled()
    expect(errorSpy).not.toHaveBeenCalled()
  })

  it('downloads azaris-agent.json with only name and color after explicit consent and offers separate Cloud import click', async () => {
    vi.useFakeTimers()
    const createdBlobs: Blob[] = []
    const createObjectURL = vi.fn((obj: Blob | MediaSource) => {
      if (obj instanceof Blob) createdBlobs.push(obj)
      return 'blob:azaris-export-1'
    })
    const revokeObjectURL = vi.fn()
    vi.spyOn(URL, 'createObjectURL').mockImplementation(createObjectURL)
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(revokeObjectURL)

    const clickedAnchors: { href: string; download: string; rel: string }[] = []
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      clickedAnchors.push({ href: this.href, download: this.download, rel: this.rel })
    })

    const onImport = vi.fn()
    act(() => root.render(<AgentTransferPanel agent={atlas} onImport={onImport} />))

    const consentBox = findCheckboxByLabel(container, 'I have reviewed the fields above')
    const downloadBtn = findButtonByText(container, 'Download azaris-agent.json')
    expect(downloadBtn.disabled).toBe(true)

    clickEl(consentBox)
    expect(consentBox.checked).toBe(true)
    expect(downloadBtn.disabled).toBe(false)

    clickEl(downloadBtn)

    expect(createdBlobs.length).toBe(1)
    expect(createdBlobs[0].type).toBe('application/json;charset=utf-8')
    const downloadedPayload = parseAgentTransfer(await createdBlobs[0].text())
    expect(downloadedPayload).toEqual({
      format: 'azaris-community-agent',
      version: 1,
      name: 'Atlas',
      color: '#3868ee',
    })
    expect('identity' in downloadedPayload).toBe(false)
    expect('instructions' in downloadedPayload).toBe(false)

    expect(clickedAnchors).toEqual([{
      href: 'blob:azaris-export-1',
      download: 'azaris-agent.json',
      rel: 'noopener',
    }])

    act(() => { vi.advanceTimersByTime(1000) })
    expect(revokeObjectURL).toHaveBeenCalledExactlyOnceWith('blob:azaris-export-1')
    vi.useRealTimers()

    // Download never auto-opens Cloud import.
    expect(onImport).not.toHaveBeenCalled()

    const importBtn = findButtonByText(container, 'Open Cloud import (beta)')
    clickEl(importBtn)
    expect(onImport).toHaveBeenCalledOnce()
  })

  it('loads SOUL.md and HERMES.md separately only on opt-in and exports edited fields', async () => {
    const createdBlobs: Blob[] = []
    const createObjectURL = vi.fn((obj: Blob | MediaSource) => {
      if (obj instanceof Blob) createdBlobs.push(obj)
      return 'blob:azaris-export-2'
    })
    const revokeObjectURL = vi.fn()
    vi.spyOn(URL, 'createObjectURL').mockImplementation(createObjectURL)
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(revokeObjectURL)
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})

    const soulDeferred = createDeferred<Response>()
    const hermesDeferred = createDeferred<Response>()
    agentFetchMock.mockImplementation((url: string) => {
      if (url === '/api/agent-transfer?file=SOUL.md') return soulDeferred.promise
      if (url === '/api/agent-transfer?file=HERMES.md') return hermesDeferred.promise
      throw new Error(`Unexpected URL: ${url}`)
    })

    act(() => root.render(<AgentTransferPanel agent={atlas} onImport={vi.fn()} />))

    // Opt into SOUL.md only.
    const soulToggle = findCheckboxByLabel(container, 'Include SOUL.md')
    clickEl(soulToggle)

    expect(agentFetchMock).toHaveBeenCalledTimes(1)
    expect(agentFetchMock.mock.calls[0][0]).toBe('/api/agent-transfer?file=SOUL.md')
    expect(agentFetchMock.mock.calls[0][1]).toMatchObject({
      cache: 'no-store',
      credentials: 'same-origin',
    })
    expect(container.textContent).toContain('Loading SOUL.md')

    // Consent checkbox disabled while optional file is loading.
    const consentBox = findCheckboxByLabel(container, 'I have reviewed the fields above')
    expect(consentBox.disabled).toBe(true)

    soulDeferred.resolve(jsonResponse({ text: 'Original soul text before review' }))
    await flushMicrotasks()

    expect(consentBox.disabled).toBe(false)
    const soulTextarea = container.querySelector<HTMLTextAreaElement>('textarea')!
    expect(soulTextarea.value).toBe('Original soul text before review')

    // Redact SOUL.md and edit name + color.
    setInputValue(soulTextarea, 'Clean reviewed soul')
    const nameInput = container.querySelector<HTMLInputElement>('input[type="text"]')!
    setInputValue(nameInput, 'Atlas Export')
    const emeraldRadio = container.querySelector<HTMLInputElement>('input[type="radio"][value="#139c79"]')!
    clickEl(emeraldRadio)

    // Opt into HERMES.md separately.
    const hermesToggle = findCheckboxByLabel(container, 'Include HERMES.md')
    clickEl(hermesToggle)
    expect(agentFetchMock).toHaveBeenCalledTimes(2)
    expect(agentFetchMock.mock.calls[1][0]).toBe('/api/agent-transfer?file=HERMES.md')

    hermesDeferred.resolve(jsonResponse({ text: 'Always verify facts.' }))
    await flushMicrotasks()

    const textareas = [...container.querySelectorAll<HTMLTextAreaElement>('textarea')]
    expect(textareas.length).toBe(2)
    expect(textareas[1].value).toBe('Always verify facts.')
    setInputValue(textareas[1], 'Keep answers brief.')

    clickEl(consentBox)
    clickEl(findButtonByText(container, 'Download azaris-agent.json'))

    expect(createdBlobs.length).toBe(1)
    expect(parseAgentTransfer(await createdBlobs[0].text())).toEqual({
      format: 'azaris-community-agent',
      version: 1,
      name: 'Atlas Export',
      color: '#139c79',
      identity: 'Clean reviewed soul',
      instructions: 'Keep answers brief.',
    })
  })

  it('clears acknowledgement and post-download state whenever any field or opt-in changes', async () => {
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:azaris-export-3')
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    agentFetchMock.mockResolvedValue(jsonResponse({ text: 'Initial soul' }))

    act(() => root.render(<AgentTransferPanel agent={atlas} onImport={vi.fn()} />))

    const consentBox = findCheckboxByLabel(container, 'I have reviewed the fields above')
    const nameInput = container.querySelector<HTMLInputElement>('input[type="text"]')!
    const soulToggle = findCheckboxByLabel(container, 'Include SOUL.md')

    // Acknowledge and download.
    clickEl(consentBox)
    clickEl(findButtonByText(container, 'Download azaris-agent.json'))
    expect(container.textContent).toContain('Open Cloud import (beta)')

    // Editing name clears consent and post-download banner.
    setInputValue(nameInput, 'Atlas Renamed')
    expect(consentBox.checked).toBe(false)
    expect(findButtonByText(container, 'Download azaris-agent.json').disabled).toBe(true)
    expect(container.textContent).not.toContain('Open Cloud import (beta)')

    // Changing color clears consent.
    clickEl(consentBox)
    expect(consentBox.checked).toBe(true)
    clickEl(container.querySelector<HTMLInputElement>('input[type="radio"][value="#ef4444"]')!)
    expect(consentBox.checked).toBe(false)

    // Enabling SOUL.md clears consent.
    clickEl(consentBox)
    expect(consentBox.checked).toBe(true)
    clickEl(soulToggle)
    await flushMicrotasks()
    expect(consentBox.checked).toBe(false)

    // Editing SOUL.md text clears consent.
    clickEl(consentBox)
    expect(consentBox.checked).toBe(true)
    setInputValue(container.querySelector<HTMLTextAreaElement>('textarea')!, 'Updated soul')
    expect(consentBox.checked).toBe(false)

    // Disabling SOUL.md clears consent.
    clickEl(consentBox)
    expect(consentBox.checked).toBe(true)
    clickEl(soulToggle)
    expect(consentBox.checked).toBe(false)
    expect(container.querySelectorAll('textarea').length).toBe(0)
  })

  it('aborts and ignores stale responses on disable and clears previous edits on re-enable', async () => {
    const first = createDeferred<Response>()
    const second = createDeferred<Response>()
    const signals: AbortSignal[] = []
    let call = 0
    agentFetchMock.mockImplementation((_url: string, init?: RequestInit) => {
      if (init?.signal) signals.push(init.signal)
      call += 1
      return call === 1 ? first.promise : second.promise
    })

    act(() => root.render(<AgentTransferPanel agent={atlas} onImport={vi.fn()} />))
    const soulToggle = findCheckboxByLabel(container, 'Include SOUL.md')

    // Enable, then immediately disable while in-flight.
    clickEl(soulToggle)
    expect(signals.length).toBe(1)
    expect(signals[0].aborted).toBe(false)

    clickEl(soulToggle)
    expect(signals[0].aborted).toBe(true)

    // Resolve stale first request even though aborted; UI must ignore it.
    first.resolve(jsonResponse({ text: 'Stale soul data' }))
    await flushMicrotasks()
    expect(soulToggle.checked).toBe(false)
    expect(container.querySelector('textarea')).toBeNull()

    // Re-enable -> fresh fetch.
    clickEl(soulToggle)
    second.resolve(jsonResponse({ text: 'Fresh soul data' }))
    await flushMicrotasks()
    const textarea = container.querySelector<HTMLTextAreaElement>('textarea')!
    expect(textarea.value).toBe('Fresh soul data')

    // Edit text, disable, and confirm edits are cleared.
    setInputValue(textarea, 'Edited before disable')
    clickEl(soulToggle)
    expect(container.querySelector('textarea')).toBeNull()
  })

  it('resets all state and ignores stale responses when switching agents', async () => {
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:azaris-export-4')
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})

    const atlasSoul = createDeferred<Response>()
    const signals: AbortSignal[] = []
    agentFetchMock.mockImplementation((url: string, init?: RequestInit) => {
      if (init?.signal) signals.push(init.signal)
      if (url === '/api/agent-transfer?file=SOUL.md') return atlasSoul.promise
      return Promise.resolve(jsonResponse({ text: 'Atlas instructions' }))
    })

    act(() => root.render(<AgentTransferPanel agent={atlas} onImport={vi.fn()} />))

    // Customize Atlas and start an in-flight SOUL.md fetch.
    setInputValue(container.querySelector<HTMLInputElement>('input[type="text"]')!, 'Edited Atlas')
    clickEl(findCheckboxByLabel(container, 'Include HERMES.md'))
    await flushMicrotasks()
    clickEl(findCheckboxByLabel(container, 'Include SOUL.md'))
    expect(signals.at(-1)?.aborted).toBe(false)

    // Switch to Scout while Atlas's SOUL.md request is still in-flight.
    act(() => root.render(<AgentTransferPanel agent={scout} onImport={vi.fn()} />))

    expect(signals.at(-1)?.aborted).toBe(true)

    // Late resolution from Atlas must not bleed into Scout.
    atlasSoul.resolve(jsonResponse({ text: 'Atlas private identity' }))
    await flushMicrotasks()

    const nameInput = container.querySelector<HTMLInputElement>('input[type="text"]')!
    expect(nameInput.value).toBe('Scout')
    expect(container.textContent).toContain('#139c79')
    expect(findCheckboxByLabel(container, 'Include SOUL.md').checked).toBe(false)
    expect(findCheckboxByLabel(container, 'Include HERMES.md').checked).toBe(false)
    expect(findCheckboxByLabel(container, 'I have reviewed the fields above').checked).toBe(false)
    expect(container.querySelectorAll('textarea').length).toBe(0)
    expect(container.textContent).not.toContain('Atlas private identity')
  })

  it('handles file load errors and supports retry while ignoring stale responses', async () => {
    const retryDeferred = createDeferred<Response>()
    const signals: AbortSignal[] = []
    agentFetchMock
      .mockResolvedValueOnce(jsonResponse({ error: 'SOUL.md is temporarily locked.' }, 500))
      .mockImplementationOnce((_url: string, init?: RequestInit) => {
        if (init?.signal) signals.push(init.signal)
        return retryDeferred.promise
      })

    act(() => root.render(<AgentTransferPanel agent={atlas} onImport={vi.fn()} />))

    const soulToggle = findCheckboxByLabel(container, 'Include SOUL.md')
    clickEl(soulToggle)
    await flushMicrotasks()

    const alert = container.querySelector('[role="alert"]')!
    expect(alert.textContent).toContain('SOUL.md is temporarily locked.')
    expect(findCheckboxByLabel(container, 'I have reviewed the fields above').disabled).toBe(true)
    expect(findButtonByText(container, 'Download azaris-agent.json').disabled).toBe(true)

    // Click Retry -> loads fresh content.
    clickEl(findButtonByText(container, 'Retry SOUL.md'))
    expect(container.textContent).toContain('Loading SOUL.md')
    expect(agentFetchMock).toHaveBeenCalledTimes(2)

    retryDeferred.resolve(jsonResponse({ text: 'Recovered soul text' }))
    await flushMicrotasks()

    expect(container.querySelector('[role="alert"]')).toBeNull()
    expect(container.querySelector<HTMLTextAreaElement>('textarea')!.value).toBe('Recovered soul text')
    expect(findCheckboxByLabel(container, 'I have reviewed the fields above').disabled).toBe(false)

    // Network rejection on HERMES.md -> safe fallback -> disable during retry ignores late response.
    const hermesRetry = createDeferred<Response>()
    const hermesSignals: AbortSignal[] = []
    agentFetchMock
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockImplementationOnce((_url: string, init?: RequestInit) => {
        if (init?.signal) hermesSignals.push(init.signal)
        return hermesRetry.promise
      })

    const hermesToggle = findCheckboxByLabel(container, 'Include HERMES.md')
    clickEl(hermesToggle)
    await flushMicrotasks()
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('Couldn’t load HERMES.md')

    clickEl(findButtonByText(container, 'Retry HERMES.md'))
    expect(hermesSignals[0]?.aborted).toBe(false)
    clickEl(hermesToggle)
    expect(hermesSignals[0]?.aborted).toBe(true)

    hermesRetry.resolve(jsonResponse({ text: 'Late retry instructions' }))
    await flushMicrotasks()
    expect(hermesToggle.checked).toBe(false)
    expect(container.textContent).not.toContain('Late retry instructions')
  })

  it('omits empty optional file text cleanly when exporting', async () => {
    const createdBlobs: Blob[] = []
    vi.spyOn(URL, 'createObjectURL').mockImplementation((obj: Blob | MediaSource) => {
      if (obj instanceof Blob) createdBlobs.push(obj)
      return 'blob:azaris-export-empty'
    })
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    agentFetchMock.mockResolvedValueOnce(jsonResponse({ text: '   ' }))

    act(() => root.render(<AgentTransferPanel agent={atlas} onImport={vi.fn()} />))

    clickEl(findCheckboxByLabel(container, 'Include SOUL.md'))
    await flushMicrotasks()
    expect(container.textContent).toContain('SOUL.md is empty and will be omitted')

    clickEl(findCheckboxByLabel(container, 'I have reviewed the fields above'))
    clickEl(findButtonByText(container, 'Download azaris-agent.json'))

    expect(createdBlobs.length).toBe(1)
    const parsed = parseAgentTransfer(await createdBlobs[0].text())
    expect(parsed).toEqual({
      format: 'azaris-community-agent',
      version: 1,
      name: 'Atlas',
      color: '#3868ee',
    })
    expect('identity' in parsed).toBe(false)
  })

  it('surfaces safe Error.message from serializeAgentTransfer without downloading or offering import', async () => {
    const createObjectURL = vi.fn(() => 'blob:should-not-happen')
    vi.spyOn(URL, 'createObjectURL').mockImplementation(createObjectURL)
    agentFetchMock.mockResolvedValueOnce(jsonResponse({ text: 'api_key = sk-' + 'x'.repeat(20) }))

    const onImport = vi.fn()
    act(() => root.render(<AgentTransferPanel agent={atlas} onImport={onImport} />))

    clickEl(findCheckboxByLabel(container, 'Include SOUL.md'))
    await flushMicrotasks()

    clickEl(findCheckboxByLabel(container, 'I have reviewed the fields above'))
    clickEl(findButtonByText(container, 'Download azaris-agent.json'))

    const alert = container.querySelector('[role="alert"]')!
    expect(alert.textContent).toContain('This profile may contain a credential.')
    expect(createObjectURL).not.toHaveBeenCalled()
    expect(container.textContent).not.toContain('Open Cloud import (beta)')
    expect(onImport).not.toHaveBeenCalled()
  })

  it('validates empty name, warns when draft exceeds MAX_TRANSFER_BYTES, and rejects oversized downloads', async () => {
    const createObjectURL = vi.fn(() => 'blob:should-not-happen')
    vi.spyOn(URL, 'createObjectURL').mockImplementation(createObjectURL)
    const hugeText = 'a'.repeat(MAX_TRANSFER_BYTES + 128)
    agentFetchMock.mockResolvedValueOnce(jsonResponse({ text: hugeText }))

    act(() => root.render(<AgentTransferPanel agent={atlas} onImport={vi.fn()} />))

    const nameInput = container.querySelector<HTMLInputElement>('input[type="text"]')!
    setInputValue(nameInput, '   ')
    expect(nameInput.getAttribute('aria-invalid')).toBe('true')
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('Enter a name')
    expect(findCheckboxByLabel(container, 'I have reviewed the fields above').disabled).toBe(true)

    setInputValue(nameInput, 'Atlas')
    clickEl(findCheckboxByLabel(container, 'Include SOUL.md'))
    await flushMicrotasks()

    const sizeEl = container.querySelector('.az-transfer-size')!
    expect(sizeEl.getAttribute('data-over-limit')).toBe('true')
    expect(container.textContent).toContain('exceeds the 128 KiB transfer limit')

    clickEl(findCheckboxByLabel(container, 'I have reviewed the fields above'))
    clickEl(findButtonByText(container, 'Download azaris-agent.json'))
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('64 KiB')
    expect(createObjectURL).not.toHaveBeenCalled()
  })

  it('keeps source free of console logging, browser storage, raw fetch, and includes dark/reduced-motion CSS', () => {
    const tsx = readFileSync(join(__dirname, 'AgentTransfer.tsx'), 'utf8')
    expect(tsx).toContain("from '@azaris/ui/agent-transfer'")
    expect(tsx).toContain("from '../../api/client'")
    expect(tsx).not.toMatch(/\bconsole\./)
    expect(tsx).not.toMatch(/\blocalStorage\b|\bsessionStorage\b|\bindexedDB\b/)
    expect(tsx).not.toMatch(/(?<![a-zA-Z0-9_])fetch\(/)
    expect(tsx).not.toContain('window.open')

    const css = readFileSync(join(__dirname, 'agent-transfer.css'), 'utf8')
    expect(css).toContain('.dark ')
    expect(css).toContain('prefers-reduced-motion: reduce')
    expect(css).toContain('pointer: coarse')
  })
})
