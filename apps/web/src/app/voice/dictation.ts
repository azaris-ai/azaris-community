import { enabled } from '../preferences'
import { Listener } from './listener'
import { openMicrophone, type Microphone } from './microphone'
import { leaveTurn, takeTurn } from './turn'
import { hear, tidy, warmVoice } from './voice'

// Dictation puts what is said into the message box. It never sends anything.

export type DictationState = { on: false; tidying?: boolean; error?: string } | { on: true; since?: number }

const alone = 60_000 // without a word, somebody forgot about it

/** Each piece is written down by itself, so one after a pause can start small. */
export const opening = (before: string, text: string) =>
  /(?:^|[.!?…]["”’)]?)\s*$/.test(before) ? text.charAt(0).toLocaleUpperCase() + text.slice(1) : text

/** `box` is what the message box holds, and `write` changes it. */
export class Dictation {
  private state: DictationState = { on: false }
  private listeners = new Set<() => void>()
  private listener?: Listener
  private mic?: Microphone
  /** What was in the box before, what was said since, and what may change. */
  private base = ''
  private said = ''
  private maybe = ''
  private wrote = ''
  private skip = false
  private ending?: Promise<void>
  private tidying?: AbortController

  constructor(private agent: string, private box: () => string, private write: (text: string) => void) {}

  get = () => this.state
  subscribe = (update: () => void) => {
    this.listeners.add(update)
    return () => { this.listeners.delete(update) }
  }
  private set(state: DictationState) {
    this.state = state
    this.listeners.forEach(update => update())
  }

  private draw() {
    const { base, said, maybe } = this
    const words = [said, maybe].filter(Boolean).join(' ')
    this.write(this.wrote = words && base && !/\s$/.test(base) ? base + ' ' + words : base + words)
  }

  /** Somebody typed meanwhile: what they made of it stays as it is. */
  private notice() {
    const now = this.box()
    if (now === this.wrote) return
    const open = !!this.maybe && now.endsWith(this.maybe)
    this.skip = !!this.maybe && !open
    this.base = open ? now.slice(0, -this.maybe.length) : now
    this.said = ''
    if (!open) this.maybe = ''
    this.wrote = now
  }

  async start() {
    if (this.state.on) return
    this.tidying?.abort()
    takeTurn(this.stop)
    this.base = this.wrote = this.box()
    this.said = this.maybe = ''
    this.skip = false
    this.set({ on: true })
    warmVoice(this.agent)
    let mic: Microphone | undefined
    const listener = this.listener = new Listener(samples => hear(samples, mic!.rate, this.agent), {
      onText: text => {
        this.notice()
        if (this.skip) return
        this.maybe = opening(this.said || this.base, text)
        this.draw()
      },
      onDone: text => {
        this.notice()
        this.maybe = ''
        if (this.skip) { this.skip = false; return }
        this.said = [this.said, opening(this.said || this.base, text)].filter(Boolean).join(' ')
        this.draw()
      },
      onError: error => this.fail(error),
    })
    try {
      mic = await openMicrophone(frame => {
        listener.frame(frame)
        if (listener.quietMs > alone) void this.finish()
      }, reason => this.fail(Error(reason)))
    } catch (error) { return this.fail(error) }
    // Stopped while the browser was still asking.
    if (this.listener !== listener || !this.state.on || this.ending) return mic.close()
    this.mic = mic
    this.set({ on: true, since: Date.now() })
  }

  /** Stop listening, and wait for the last words. */
  finish() {
    if (!this.state.on) return Promise.resolve()
    return this.ending ??= (async () => {
      this.mic?.close()
      const ended = await Promise.race([this.listener?.finishUp().then(() => true), new Promise(resolve => setTimeout(resolve, 8000))])
      if (!ended && this.state.on) this.fail(Error('The last words couldn’t be written down.'))
      else this.end()
    })()
  }
  stop = () => void this.finish().then(() => this.tidyUp())

  /** Has the filler words taken out, for who wants that. */
  private async tidyUp() {
    const { said, wrote } = this
    if (this.state.on || this.state.error || !said || !enabled('tidy-dictation') || this.box() !== wrote) return
    const run = this.tidying = new AbortController()
    this.set({ on: false, tidying: true })
    const text = await tidy(said, this.agent, run.signal).catch(() => said)
    if (run.signal.aborted) return
    this.set({ on: false })
    if (this.box() !== wrote) return // sent, or changed by hand
    this.said = text
    this.draw()
  }

  /** The message box as it is now, with what was just heard. */
  text = () => this.box()

  private fail(error: unknown) { this.end(error instanceof Error ? error.message : 'Dictation stopped. Try again.') }

  private end(error?: string) {
    if (!this.state.on) return
    this.mic?.close()
    this.listener?.close()
    this.mic = this.listener = this.ending = undefined
    leaveTurn(this.stop)
    this.set({ on: false, ...(error && { error }) })
  }

  /** The box is going away. What was heard so far is in it. */
  close = () => {
    this.tidying?.abort()
    this.end()
  }
}
