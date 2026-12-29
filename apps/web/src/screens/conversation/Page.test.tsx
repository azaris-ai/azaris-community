// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { click, find, render, unmount } from '../../mock/testing'
import { Page } from './Page'

afterEach(() => { unmount(); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers() })

// Whether another program has the port can't always be told beforehand. See
// scripts/page_sandbox.cjs for this in a real browser.
it('offers a page plainly when it doesn’t open at its own address', async () => {
  vi.useFakeTimers()
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Chrome/146.0.0.0')
  vi.stubGlobal('fetch', async () => { throw new TypeError('Failed to fetch') })
  render(<Page page={{ title: 'Chart', html: '<p>mine</p>' }}/>)
  await act(async () => {})
  const frame = () => document.querySelector('iframe')
  // Something loads there, and never asks for the page.
  const strange = () => act(() => { frame()!.dispatchEvent(new Event('load')); vi.advanceTimersByTime(1600) })
  expect(frame()!.getAttribute('src')).toMatch(/^http:\/\/page-.*\.localhost/)
  strange()
  expect(frame()).toBeNull()
  expect(document.body.textContent).toContain('This page didn’t open.')
  expect(document.body.textContent).toContain('it could pass what’s in it on to a website')
  await click('Show it anyway')
  expect(frame()!.getAttribute('src')).toBeNull()
  expect(frame()!.getAttribute('srcdoc')).toContain('<p>mine</p>')
  // There is no plainer way than that.
  strange()
  expect(document.body.textContent).toContain('This page didn’t open.')
  expect(find('Show it anyway')).toBeFalsy()
})
