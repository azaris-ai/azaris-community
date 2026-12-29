// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, expect, it } from 'vitest'
import { render, start, stop, unmount, until } from '../mock/testing'
import { chatSession } from './conversation'
import { useOpenChat } from './openChat'
import { linkNote, usePromptLink } from './promptLink'
import { getRoute, navigate } from './router'
import { startStore } from './store'

// The open chat writes its own address, and must leave the link's alone.
function Chat() { useOpenChat(); return null }
function Page() { usePromptLink(); return <Chat/> }
afterEach(() => { unmount(); stop() })

it('fills in the text each time a prompt link is followed, not only at first', async () => {
  start({ mode: 'external' })
  await startStore()
  render(<Page/>)
  const seen = new Set<string>()
  for (const text of ['Hello there', 'Hello again']) {
    act(() => navigate('/app/new?prompt=' + encodeURIComponent(text)))
    await until(() => getRoute().session && !seen.has(getRoute().session!))
    const { agent, session } = getRoute()
    seen.add(session!)
    expect(chatSession(agent!, session!).get().draft).toBe(text)
    expect(linkNote(session!)).toContain('came from a link')
  }
})
