import { expect, it } from 'vitest'
import { connectorLink } from './connectorLinks'

const read = (search: string) => connectorLink(new URLSearchParams(search))

it('opens the right catalog even when a link carries the opposite marker', () => {
  expect(read('plugins=1&open=telegram')).toEqual({kind:'talk',id:'telegram'})
  expect(read('talk=1&open=github')).toEqual({kind:'plugins',id:'github'})
  expect(read('open=google_drive')).toEqual({kind:'plugins',id:'google_drive'})
  expect(read('open=gmail')).toEqual({kind:'plugins',id:'gmail'})
  expect(read('plugins=1&find=Google+Calendar')).toEqual({kind:'plugins',query:'Google Calendar'})
  expect(read('talk=1')).toEqual({kind:'talk'})
})

it('only recognizes simple public connector ids', () => {
  for (const value of ['../telegram','https://site.invalid','app:gmail','a'.repeat(65),'']) {
    expect(read('open='+encodeURIComponent(value))).toBeUndefined()
  }
})
