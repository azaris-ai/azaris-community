import { expect, it } from 'vitest'
import { frameMs, Listener } from './listener'

// Each frame is one sample: its number. So what is asked to be written down
// says which frames it was made of.
function setup(answer: (samples: number[]) => string | Promise<string> = s => `${s[0]}-${s.at(-1)}`) {
  const done: string[] = [], texts: string[] = [], errors: unknown[] = [], asked: number[][] = []
  let n = 0
  const listener = new Listener(async samples => { asked.push([...samples]); return answer([...samples]) }, {
    onText: t => texts.push(t), onDone: t => done.push(t), onError: e => errors.push(e),
  })
  /** So many milliseconds at this loudness. */
  async function sound(ms: number, level: number) {
    for (let i = 0; i < ms / frameMs; i++) {
      listener.frame({ samples: Int16Array.of(n++), level })
      await Promise.resolve()
      await new Promise(resolve => setImmediate(resolve))
    }
  }
  return { listener, sound, done, texts, errors, asked, at: () => n }
}

it('writes down each stretch of talk once, with the moment before it', async () => {
  const s = setup()
  await s.sound(1000, .001)
  const from = s.at()
  await s.sound(1500, .08)
  const to = s.at()
  await s.sound(1000, .001)
  expect(s.done.length).toBe(1)
  const [first, last] = s.done[0].split('-').map(Number)
  expect(from - first).toBeGreaterThan(4)
  expect(from - first).toBeLessThan(11)
  expect(last).toBeGreaterThanOrEqual(to)
  expect(s.texts.length).toBeGreaterThan(0)
  // The end was ready before the pause was over.
  expect(s.asked.at(-1)!.at(-1)).toBe(last)
  expect(s.listener.settled).toBe(true)
})

it('ignores a click and the hum of the room', async () => {
  const s = setup()
  await s.sound(500, .001)
  await s.sound(64, .5)
  for (let level = .001; level < .03; level *= 1.02) await s.sound(200, level)
  await s.sound(3000, .03)
  expect(s.asked).toEqual([])
})

it('gives up on a noise that has no words and gets used to it', async () => {
  const s = setup(() => '')
  await s.sound(500, .001)
  await s.sound(20_000, .05)
  expect(s.done.every(t => t === '')).toBe(true)
  expect(s.done.length).toBeLessThan(4)
  expect(s.listener.hearing).toBe(false)
})

it('cuts endless talk where it is quiet and loses nothing', async () => {
  const s = setup()
  await s.sound(500, .001)
  for (let i = 0; i < 12; i++) { await s.sound(2500, .08 + i / 1000); await s.sound(192, .001) }
  await s.sound(1000, .001)
  expect(s.done.length).toBe(2)
  const [a, b] = s.done.map(t => t.split('-').map(Number))
  expect(b[0] - a[1]).toBe(1)
})

it('keeps the order when an answer is late, and shows what is not final yet', async () => {
  let slow: ((text: string) => void) | undefined
  let calls = 0
  const s = setup(() => ++calls === 1 ? new Promise<string>(resolve => { slow = resolve }) : 'two')
  await s.sound(320, .001)
  await s.sound(300, .08)
  await s.sound(800, .001)
  await s.sound(1200, .08)
  await s.sound(800, .001)
  expect(s.done).toEqual([])
  expect(s.listener.settled).toBe(false)
  slow!('one')
  await s.sound(64, .001)
  expect(s.done).toEqual(['one', 'two'])
})

it('says when nothing can be written down', async () => {
  const s = setup(() => { throw Error('off') })
  await s.sound(320, .001)
  await s.sound(500, .08)
  await s.listener.finishUp()
  expect(s.errors.length).toBe(1)
  await s.sound(500, .08)
  expect(s.listener.hearing).toBe(false)
})
