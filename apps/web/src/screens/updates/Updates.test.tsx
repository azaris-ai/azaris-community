// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { getRoute } from '../../app/router'
import { click, find, page, render, start, stop, unmount, until } from '../../mock/testing'
import { Updates } from './Updates'

afterEach(() => { unmount(); stop() })

const open = () => {
  const server = start({ runtime: { default: { updates: [
    { id: 'u1', title: 'Morning briefing', kind: 'routine', text: '- one\n- two', at: Date.now() - 1000 },
    { id: 'u2', title: '', text: 'The nursery wrote back.', at: Date.now() - 2000, read: true },
  ] } } })
  render(<Updates agent="default" name="Atlas"/>)
  return server
}
const unread = async () => (await (await fetch('/api/updates')).json()).unread

describe('the Updates page', () => {
  it('reads them on the server, and keeps the mark until the owner takes it away', async () => {
    open()
    await until(() => page.querySelector('.border-primary\\/35'))
    expect(page.textContent).toContain('1 new')
    expect(page.textContent).toContain('Note from Atlas')
    for (const end = Date.now() + 3000; await unread();) if (Date.now() > end) throw Error('Nothing was read.')
    expect(page.querySelectorAll('.border-primary\\/35')).toHaveLength(1)
    await click('Mark all read')
    expect(page.querySelector('.border-primary\\/35')).toBeNull()
    expect(find('Mark all read')).toBeUndefined()
  })

  it('clears one for good', async () => {
    open()
    await click('Clear this update')
    await until(() => !page.textContent!.includes('Morning briefing'))
    let left: { id: string }[] = []
    for (const end = Date.now() + 3000; left.length !== 1;) {
      left = (await (await fetch('/api/updates')).json()).updates
      if (Date.now() > end) throw Error('Still there.')
    }
    expect(left[0].id).toBe('u2')
  })

  it('replies in a chat of its own', async () => {
    open()
    await click('Reply in chat')
    await until(() => getRoute().session)
    expect(getRoute().page).toBe('chat')
  })

  it('says what will land here', async () => {
    start()
    render(<Updates agent="default" name="Atlas"/>)
    await until(() => page.textContent!.includes('Nothing yet. When Atlas finishes a routine'))
  })
})
