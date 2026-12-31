// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { click, find, page, render, start, stop, unmount, until } from '../mock/testing'
import { AccountButton } from '../frame/Footer'
import { NightlyPill } from '../frame/NightlyPill'
import { UpdatePill } from '../frame/UpdatePill'
import type { Desktop, DesktopUpdate, UpdateChannel } from './desktop'
import { hear, notificationsOn, resetNotificationsForTests, useNotifier } from './notifications'
import { getRoute } from './router'
import { blankChat, getState, resetStoreForTests } from './store'

const notes: { title: string; body: string; tag: string }[] = []
let clicked = (_: string) => {}, changed = (_: DesktopUpdate) => {}
const install = vi.fn(async () => true)

beforeEach(() => {
  start()
  localStorage.clear()
  notes.length = 0
  resetNotificationsForTests()
  resetStoreForTests({ phase: 'ready', agents: [{ id: 'default', name: 'Atlas', color: '#3868ee' }, { id: 'fern', name: 'Fern', color: '#22c55e' }] })
  const app: Desktop = {
    updates: { get: async () => ({ kind: 'downloading', version: '2.0.0', percent: 42 }), onChange: callback => { changed = callback; return () => {} }, install },
    notifications: { show: async note => { notes.push(note); return true }, onClick: callback => { clicked = callback; return () => {} }, setBadge: async () => {} },
  }
  window.azarisDesktop = app
})
afterEach(() => { unmount(); stop(); delete window.azarisDesktop })

it('hands notifications to the app, which are on from the start, and opens the chat on a click', async () => {
  function Notifier() { useNotifier(); return null }
  render(<Notifier/>)
  expect(notificationsOn()).toBe(true)
  hear({ type: 'chat', agent: 'fern', ...blankChat('two', { preview: 'All done', unread: true }) }, blankChat('two', { running: true }))
  await until(() => notes.length)
  expect(notes).toMatchObject([{ title: 'Fern', body: 'All done' }])
  resetNotificationsForTests() // The page was reloaded since.
  act(() => clicked(notes[0].tag))
  expect(getRoute()).toMatchObject({ page: 'chat', agent: 'fern', session: 'two' })
  hear({ type: 'update', agent: 'default', title: 'News', preview: 'Read this' })
  await until(() => notes.length === 2)
  resetNotificationsForTests()
  act(() => clicked(notes[1].tag))
  expect([getRoute().page, getState().active]).toEqual(['updates', 'default'])
  act(() => clicked('gone\ntwo\nreply')) // An agent deleted since.
  expect([getRoute().page, getState().active]).toEqual(['updates', 'default'])
})

it('shows an update on its way, then restarts into it', async () => {
  render(<UpdatePill/>)
  const pill = await until(() => page.querySelector<HTMLButtonElement>('.fr-update'))
  expect(pill.textContent).toBe('Downloading update · 42%')
  expect(pill.disabled).toBe(true)
  act(() => changed({ kind: 'ready', version: '2.0.0' }))
  expect(find('Update Available: version 2.0.0. Restart to update')).toBeTruthy()
  await click(pill)
  expect(install).toHaveBeenCalledOnce()
  act(() => changed({ kind: 'none' }))
  expect(page.querySelector('.fr-update')).toBeNull()
})

it('says which updates the app gets only while they are nightly, and opens their switch', async () => {
  let turned = (_: UpdateChannel | null) => {}
  Object.assign(window.azarisDesktop!.updates, { channel: async () => ({ version: '0.8.2', nightly: false }),
    onChannel: (callback: typeof turned) => { turned = callback; return () => {} } })
  render(<NightlyPill/>)
  await act(async () => {})
  expect(page.querySelector('.fr-nightly')).toBeNull()
  act(() => turned({ version: '0.9.0-nightly.41', nightly: true }))
  expect(page.querySelector('.fr-nightly')?.textContent).toBe('Nightly 0.9.0 (41)')
  await click('Nightly 0.9.0 (41). Open app updates')
  expect([getRoute().page, window.location.hash]).toEqual(['settings', '#updates'])
  unmount()
  // An older app has no such thing.
  delete window.azarisDesktop!.updates.channel
  render(<NightlyPill/>)
  expect(page.querySelector('.fr-nightly')).toBeNull()
})

it('opens the workspace in the browser from the account menu, in the app only', async () => {
  const openInBrowser = vi.fn(async () => {})
  window.azarisDesktop!.openInBrowser = openInBrowser
  render(<AccountButton/>)
  await click('Account')
  await click('Open in browser')
  expect(openInBrowser).toHaveBeenCalledWith()
  unmount()
  delete window.azarisDesktop
  render(<AccountButton/>)
  await click('Account')
  expect(page.textContent).toContain('Send feedback')
  expect(page.textContent).not.toContain('Open in browser')
})

it('is not there in a browser', () => {
  delete window.azarisDesktop
  render(<UpdatePill/>)
  expect(page.querySelector('.fr-update')).toBeNull()
  expect(notificationsOn()).toBe(false)
})
