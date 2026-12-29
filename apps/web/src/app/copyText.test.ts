// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { copyText } from './copyText'

afterEach(() => { vi.unstubAllGlobals(); Reflect.deleteProperty(document, 'execCommand') })

it('copies, falls back where the page has no clipboard, and says when neither works', async () => {
  const writeText = vi.fn(async (_: string) => {})
  vi.stubGlobal('navigator', { clipboard: { writeText } })
  expect(await copyText('a')).toBe(true)
  expect(writeText).toHaveBeenCalledWith('a')

  vi.stubGlobal('navigator', {})
  let copied = ''
  document.execCommand = () => { copied = (document.activeElement as HTMLTextAreaElement).value; return true }
  expect(await copyText('b')).toBe(true)
  expect(copied).toBe('b')
  expect(document.querySelector('textarea')).toBeNull()

  document.execCommand = () => { throw Error('no') }
  expect(await copyText('c')).toBe(false)
})
