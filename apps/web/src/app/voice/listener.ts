// Turns the microphone's sound into text. It finds where talk starts and ends
// by how loud it is, compared with the room, and has each stretch written
// down. Everything is counted in frames, not by a clock, so a page in the
// background and a test behave the same.

export type Frame = { samples: Int16Array; level: number }
export const frameMs = 32
const frames = (ms: number) => Math.round(ms / frameMs)

const lead = frames(320) // kept from before the talk was noticed
const starts = 3 // loud frames in a row
const ends = frames(560) // quiet frames
const early = frames(224) // quiet, but maybe only a breath: have it written already
const often = frames(900)
const longest = frames(20_000)
const stuck = frames(2600) // loud, and no new words
const quietest = .006

type Segment = {
  frames: Frame[]
  /** The last loud frame, and what it was when the newest text was asked for. */
  loud: number
  asked: number
  askedLoud: number
  text: string
  grew: number
  request?: Promise<string>
}

export type ListenerEvents = {
  /** The talk so far. It can still change. */
  onText?: (text: string) => void
  /** A stretch of talk ended. '' when it was only a noise. */
  onDone: (text: string) => void
  onError: (error: unknown) => void
}

export class Listener {
  private room = .002
  private before: Frame[] = []
  private run = 0
  private now?: Segment
  /** Frames since the last loud one. */
  private quiet = 0
  private last: Promise<unknown> = Promise.resolve()
  /** What stretches that ended said so far, while they are written down. */
  private ended: string[] = []
  private closed = false

  constructor(private transcribe: (samples: Int16Array) => Promise<string>, private events: ListenerEvents) {}

  /** Somebody is talking right now. */
  get hearing() { return !!this.now }
  /** Nothing said is still being written down. */
  get settled() { return !this.now && !this.ended.length }
  get quietMs() { return this.quiet * frameMs }

  frame(frame: Frame) {
    if (this.closed) return
    const { level } = frame, loud = level > Math.max(quietest, this.room * 3.2)
    this.quiet = loud ? 0 : this.quiet + 1
    const segment = this.now
    if (!segment) {
      this.learn(level)
      this.before.push(frame)
      if (this.before.length > lead) this.before.shift()
      this.run = loud ? this.run + 1 : 0
      if (this.run < starts) return
      this.now = { frames: this.before, loud: this.before.length, asked: 0, askedLoud: 0, text: '', grew: this.before.length }
      this.before = []
      this.run = 0
      return
    }
    segment.frames.push(frame)
    const length = segment.frames.length
    if (loud) segment.loud = length
    const still = length - segment.loud
    if (still >= ends) return this.end()
    if (!segment.request && segment.askedLoud < segment.loud && (still === early || length - segment.asked >= often)) this.ask(segment)
    if (length - segment.grew > stuck && length - segment.asked < often && segment.asked) {
      // Loud without words: the room got louder, or something hums.
      const recent = segment.frames.slice(-frames(1000))
      this.room = Math.max(this.room, recent.reduce((sum, f) => sum + f.level, 0) / recent.length)
      return this.end()
    }
    if (length >= longest) this.split(segment)
  }

  /** The room's own sound: quick to go down, slow to go up. */
  private learn(level: number) {
    if (!level) return // muted
    this.room = level < this.room ? this.room * .9 + level * .1 : this.room + (level - this.room) * .01
  }

  /** Has the talk so far written down. */
  private ask(segment: Segment) {
    segment.asked = segment.frames.length
    segment.askedLoud = segment.loud
    const request = segment.request = this.transcribe(join(segment.frames, segment.loud + frames(160)))
    request.then(text => {
      if (segment.request === request) segment.request = undefined
      if (this.closed || this.now !== segment) return
      if (text !== segment.text) segment.grew = segment.frames.length
      segment.text = text
      this.events.onText?.([...this.ended, text].filter(Boolean).join(' '))
    }, () => { // the end asks again, and says so when that fails too
      if (segment.request === request) segment.request = undefined
      segment.askedLoud = 0
    })
  }

  /** Too long for one go: cut where it was quietest lately. */
  private split(segment: Segment) {
    let at = segment.frames.length - frames(6000), least = Infinity
    for (let i = at; i < segment.frames.length - starts; i++) {
      const level = segment.frames[i - 1].level + segment.frames[i].level + segment.frames[i + 1].level
      if (level < least) { least = level; at = i }
    }
    const rest = segment.frames.slice(at)
    this.finish({ ...segment, frames: segment.frames.slice(0, at), loud: at, askedLoud: 0, request: undefined })
    this.now = { frames: rest, loud: Math.max(1, segment.loud - at), asked: 0, askedLoud: 0, text: '', grew: rest.length }
  }

  private end() {
    const segment = this.now!
    this.now = undefined
    this.before = segment.frames.slice(-lead)
    this.finish(segment)
  }

  private finish(segment: Segment) {
    this.ended.push(segment.text)
    const all = () => this.transcribe(join(segment.frames, segment.loud + frames(160)))
    const known = segment.askedLoud === segment.loud
    // What was asked for during the pause already has every word.
    const text = known && segment.request ? segment.request.catch(all) : known ? Promise.resolve(segment.text) : all()
    text.catch(() => {})
    this.last = this.last.then(() => text).then(text => {
      this.ended.shift()
      if (!this.closed) this.events.onDone(text)
    }, error => {
      this.ended.shift()
      if (!this.closed) this.events.onError(error)
    })
  }

  /** Don't wait for a pause to write down what was said. */
  cutHere() { if (this.now) this.end() }

  /** No more sound will come. Resolves when all of it is written down. */
  async finishUp() {
    if (this.now) this.end()
    await this.last
    this.closed = true
  }

  close() { this.closed = true }
}

function join(all: Frame[], upTo: number) {
  const used = all.slice(0, upTo)
  const out = new Int16Array(used.reduce((n, f) => n + f.samples.length, 0))
  let at = 0
  for (const { samples } of used) { out.set(samples, at); at += samples.length }
  return out
}
