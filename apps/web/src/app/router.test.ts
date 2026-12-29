// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { backTo, chatPath, getRoute, link, navigate, parse, settleScreen } from './router'

const at = (path: string) => parse(new URL(path, 'http://azaris.test'))

beforeEach(() => navigate('/app/chat/default', { replace: true, phone: 'home' }))
afterEach(() => vi.restoreAllMocks())

it('reads the hosted addresses', () => {
  expect(at('/app/chat/atlas?session=one')).toMatchObject({ page: 'chat', agent: 'atlas', session: 'one' })
  expect(at('/app/cron').page).toBe('routine')
  expect(at('/app/files').page).toBe('files')
  expect(at('/app/files/skills').page).toBe('skills')
  expect(at('/app/settings').page).toBe('settings')
  expect(at('/app/settings/agent/').page).toBe('agent-settings')
  expect(at('/').page).toBe('chat')
  expect(at('/').agent).toBeUndefined()
  expect(at('/app/chat/50%').agent).toBe('50%')
  expect(at('/app/somewhere').page).toBe('chat')
})

it('escapes an agent and a chat in an address', () => {
  const route = at(chatPath('a/b', 'c&d'))
  expect(route).toMatchObject({ agent: 'a/b', session: 'c&d' })
})

it('remembers the phone screen under each entry, so the back arrow and Back agree', () => {
  const back = vi.spyOn(window.history, 'back').mockImplementation(() => {})
  navigate('/app/chat/default', { phone: 'agent' })
  navigate('/app/chat/default?session=one', { phone: 'workspace' })
  expect(getRoute()).toMatchObject({ phone: 'workspace', under: 'agent', session: 'one' })
  backTo('agent')
  expect(back).toHaveBeenCalledOnce()
  // Opened from a link: nothing of ours is under this entry.
  backTo('home')
  expect(back).toHaveBeenCalledOnce()
  expect(getRoute().phone).toBe('home')
})

it('settles a screen without a history step', () => {
  const steps = window.history.length
  settleScreen('agent')
  expect(getRoute().phone).toBe('agent')
  expect(window.history.length).toBe(steps)
})

it('keeps the section an address names', () => {
  navigate('/app/settings/agent#storage', { replace: true })
  settleScreen('workspace')
  expect(window.location.hash).toBe('#storage')
})

it('leaves modified clicks to the browser', () => {
  const click = (extra = {}) => ({ button: 0, preventDefault: vi.fn(), ...extra }) as unknown as React.MouseEvent
  const go = link('/app/documents')
  const newTab = click({ metaKey: true })
  go.onClick(newTab)
  expect(newTab.preventDefault).not.toHaveBeenCalled()
  expect(getRoute().page).toBe('chat')
  go.onClick(click())
  expect(getRoute().page).toBe('documents')
})
