// @vitest-environment jsdom
import { afterEach, expect, it } from 'vitest'
import { startStore } from '../../app/store'
import { click, page, render, start, stop, unmount, until } from '../../mock/testing'
import LogsScreen from '.'

afterEach(() => { unmount(); stop() })

it('reads a log file, and what an agent that never came up printed', async () => {
  start({ runtime: { default: { logs: { agent: 'turn 1 finished', gateway: '', startup: 'No module named hermes' } } } })
  await startStore()
  render(<LogsScreen/>)
  const box = () => page.querySelector('pre')?.textContent ?? ''
  await until(() => box().includes('turn 1 finished'))
  await click('Errors')
  await until(() => box() === '(log file is empty)')
  await click('Gateway')
  await until(() => box().startsWith('What the agent printed while starting:'))
  expect(box()).toContain('No module named hermes')
})
