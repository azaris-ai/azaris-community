import { expect, it } from 'vitest'
import { interrupts, isTalk } from './interrupt'

const spoken = 'You have two meetings tomorrow. The first one starts at nine, with Sam.'

it.each([
  ['Stop.', true], ['Wait, wait', true], ['What about Friday?', true], ['Move it to noon', true],
  ['Okay, got it.', false], ['Mm-hmm.', false], ['Yes', false], ['Friday', false], ['', false],
  // Its own voice, back from the speakers.
  ['You have two meetings tomorrow the first one', false], ['meetings tomorrow. No, stop.', true],
  ['予定を変更してください', true],
])('“%s” stops the agent: %s', (heard, stops) => expect(interrupts(heard, spoken)).toBe(stops))

it('knows a noise from a word', () => {
  expect(['Hmm.', 'Uh', 'mm-hmm', '...'].some(isTalk)).toBe(false)
  expect(['Yes', 'No.', 'Paris', 'はい'].every(isTalk)).toBe(true)
})
