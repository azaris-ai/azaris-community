import { expect, it } from 'vitest'
import { keptHere, keyInput } from './keys'
import { queue, toAddress, type Input } from './live'

it('keeps the last place of the mouse and adds up the wheel', () => {
  const waiting: Input[] = []
  const mouse = (event: string, more = {}) => queue(waiting, { type: 'mouse', event, x: waiting.length, ...more })
  mouse('mouseMoved', { x: .1 }); mouse('mouseMoved', { x: .2 })
  mouse('mousePressed'); mouse('mousePressed')
  mouse('mouseWheel', { deltaY: 10 }); mouse('mouseWheel', { deltaY: 5, deltaX: 1 })
  expect(waiting.map(i => i.event)).toEqual(['mouseMoved', 'mousePressed', 'mousePressed', 'mouseWheel'])
  expect(waiting[0]!.x).toBe(.2)
  expect(waiting[3]).toMatchObject({ deltaX: 1, deltaY: 15 })
})

it('looks up words and opens addresses', () => {
  for (const address of ['https://a.example/x y', 'example.com', 'example.com/a?b=c', 'localhost:3000', '10.0.0.1:80/x']) expect(toAddress(' ' + address)).toBe(address)
  expect(toAddress('garden soil')).toBe('https://duckduckgo.com/?q=garden%20soil')
  expect(toAddress('what is example.com?')).toContain('?q=')
})

it('turns a Mac’s keys into the ones Linux knows', () => {
  const key = (key: string, more = {}) => ({ key, code: 'Key' + key.toUpperCase(), keyCode: 65, altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, ...more })
  expect(keyInput(key('a'))).toMatchObject({ event: 'keyDown', text: 'a', modifiers: 0 })
  expect(keyInput(key('a', { metaKey: true }))).toEqual({ type: 'key', event: 'rawKeyDown', key: 'a', code: 'KeyA', keyCode: 65, modifiers: 2 })
  expect(keyInput(key('å', { altKey: true }))).toMatchObject({ text: 'å', modifiers: 0 })
  expect(keyInput(key('Enter'))).toMatchObject({ event: 'keyDown', text: '\r', keyCode: 13 })
  expect(keyInput(key('Meta', { code: 'MetaLeft', metaKey: true }))).toMatchObject({ key: 'Control', code: 'ControlLeft', keyCode: 17 })
  expect(keyInput(key('a'), true)).toMatchObject({ event: 'keyUp' })
  expect([key('v', { metaKey: true }), key('V', { ctrlKey: true }), key('v')].map(keptHere)).toEqual([true, true, false])
})
