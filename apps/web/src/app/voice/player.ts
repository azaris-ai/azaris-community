// Plays sentences one after the other. The next two are fetched while one
// plays, so that there is no gap between them.

/** An aside is worth hearing only until there is something better to say. */
type Item = { text: string; aside?: boolean; sound?: Promise<AudioBuffer> }

const ahead = 2

export class Player {
  audio?: AudioContext
  private queue: Item[] = []
  private playing?: { item: Item; source?: AudioBufferSourceNode }
  private abort = new AbortController()
  private failed = false

  constructor(private fetchSound: (text: string, signal: AbortSignal) => Promise<ArrayBuffer>, private events: {
    /** A sentence starts. */
    onSay?: (text: string, aside?: boolean) => void
    /** Everything was said, or it was stopped by an error. */
    onIdle?: (error?: unknown) => void
  } = {}) {}

  get busy() { return !!this.playing }

  /** Get ready to play. Browsers want that to happen in a click. */
  open() {
    this.audio ??= new AudioContext()
    void this.audio.resume().catch(() => {})
  }

  say(texts: string[], aside = false) {
    if (!texts.length) return
    if (!aside) this.queue = this.queue.filter(item => !item.aside)
    this.queue.push(...texts.map(text => ({ text, aside })))
    this.fetch()
    if (!this.playing) void this.next()
  }

  private fetch() {
    const { signal } = this.abort
    for (const item of this.queue.slice(0, this.playing ? ahead : ahead + 1)) if (!item.sound) {
      item.sound = this.fetchSound(item.text, signal).then(sound => this.audio!.decodeAudioData(sound))
      item.sound.catch(() => {}) // seen when its turn comes
    }
  }

  private async next(): Promise<void> {
    const item = this.queue.shift(), { signal } = this.abort
    if (!item) {
      this.playing = undefined
      return this.events.onIdle?.()
    }
    const playing: Player['playing'] = this.playing = { item }
    this.fetch()
    try {
      this.open()
      item.sound ??= this.fetchSound(item.text, signal).then(sound => this.audio!.decodeAudioData(sound))
      const sound = await item.sound
      if (signal.aborted) return
      const source = playing.source = this.audio!.createBufferSource()
      source.buffer = sound
      source.connect(this.audio!.destination)
      source.onended = () => { if (!signal.aborted) void this.next() }
      this.events.onSay?.(item.text, item.aside)
      source.start()
      this.failed = false
    } catch (error) {
      if (signal.aborted) return
      // One sentence it can't say is left out.
      if (!this.failed && this.queue.length) { this.failed = true; return this.next() }
      this.stop()
      this.events.onIdle?.(error)
    }
  }

  /** Be quiet now, and forget the rest. */
  stop() {
    this.abort.abort()
    this.abort = new AbortController()
    const source = this.playing?.source
    this.playing = undefined
    this.queue = []
    try { source?.stop() } catch { /* It had not started. */ }
  }

  close() {
    this.stop()
    void this.audio?.close().catch(() => {})
    this.audio = undefined
  }
}
