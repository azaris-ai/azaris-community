import { describe, expect, it } from 'vitest'
import { cut, said, spokenPieces, unstuck } from './speechText'

describe('what is said of a reply', () => {
  it.each([
    ['## Your **day**', 'Your day'],
    ['- [x] Call *Sam* at `9:30`', 'Call Sam at 9:30'],
    ['See [the plan](https://example.com/a) or https://example.com/x?y=1.', 'See the plan or.'],
    ['Saved to /var/lib/azaris/report.pdf. Done 🎉👩‍💻', 'Saved to. Done'],
    ['Run 3f2a9c1de77b failed on 2026-12-23 at 24/7', 'Run failed on 2026-12-23 at 24/7'],
    ['> 5 * 3 is snake_case and 2 < 3', '5 * 3 is snake_case and 2 < 3'],
    ['***', ''], ['🎉', ''], ['![a chart](x.png)', 'a chart'],
  ])('%s', (text, spoken) => expect(said(text)).toBe(spoken))

  it('leaves out code and the inside of tables', () => {
    expect(spokenPieces('Here it is:\n\n```js\nconst a = 1. \n```\n| Name | Price |\n| --- | --- |\n| Seeds | $4 |\n\nThat is all\nMEDIA:/tmp/a.png\nDECISION: {"options": []}'))
      .toEqual(['Here it is.', 'Name, Price.', 'That is all.'])
  })

  it('does not end a sentence at Dr. or 9 a.m. or a number', () => {
    expect(spokenPieces('Dr. Lee comes at 9 a.m. on Monday, bring e.g. 3.5 kg. Then we eat something nice together.'))
      .toEqual(['Dr. Lee comes at 9 a.m. on Monday, bring e.g. 3.5 kg.', 'Then we eat something nice together.'])
  })

  it('cuts a long sentence at a comma', () => {
    const pieces = spokenPieces('word '.repeat(30) + 'here, ' + 'more '.repeat(40) + 'end.')
    expect(pieces.length).toBe(2)
    expect(pieces[0].endsWith('here,')).toBe(true)
  })
})

it('parts a thought from the headline stuck to it', () =>
  expect(spokenPieces(unstuck('**Checking the calendar**I look at it first.**Next step**Then I write.'))).toEqual(
    ['Checking the calendar.', 'I look at it first.', 'Next step.', 'Then I write.']))

describe('a reply that is still being written', () => {
  const write = (text: string, step: number) => {
    const pieces: string[] = []
    let at = 0
    for (let n = step; ; n += step) {
      const done = n >= text.length
      const next = cut(text.slice(0, n), at, { flush: done, eager: !pieces.length })
      pieces.push(...next.pieces)
      expect(next.to).toBeGreaterThanOrEqual(at)
      at = next.to
      if (done) return pieces
    }
  }
  const reply = 'Sure. You have two meetings tomorrow, and the first one starts at nine.\n\n- **Sam:** at nine\n- **Kim:** at noon. Bring the plan with you please, it matters.\n\n```\nsecret code. here.\n```\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n\nDone!'
  it.each([1, 3, 7, 50, 1000])('says every word once, whatever %i characters at a time hold', step => {
    const all = write(reply, step).join(' ')
    expect(all.replace(/\s+/g, ' ')).toBe('Sure. You have two meetings tomorrow, and the first one starts at nine. Sam: at nine. Kim: at noon. Bring the plan with you please, it matters. A, B. Done!')
  })
  it('starts early, at a comma when it must', () => {
    expect(cut('Yes. Let me', 0, { eager: true }).pieces).toEqual(['Yes.'])
    expect(cut('You have two meetings tomorrow, and the', 0, { eager: true }).pieces).toEqual(['You have two meetings tomorrow,'])
    expect(cut('You have two meetings tomorrow, and the', 0).pieces).toEqual([])
  })
})
