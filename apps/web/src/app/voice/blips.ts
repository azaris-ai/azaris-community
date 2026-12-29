// Soft blips while an agent works on what was said, so that a pause never
// sounds like a dropped line.
//
// Adapted from apps/desktop/src/lib/thinking-sound.ts of Hermes Desktop, with
// the same pitches, envelope and spacing. Copyright (c) 2025 Nous Research,
// MIT License: https://github.com/NousResearch/hermes-agent/blob/main/LICENSE

const pitches = [392, 329.6] // G4 and E4
const length = .16

export class Blips {
  private timer?: ReturnType<typeof setTimeout>
  /** All blips go through it, so that stopping fades the last one out. */
  private out?: GainNode
  private count = 0

  constructor(private audio: () => AudioContext | undefined) {}

  start(after: number) {
    if (this.timer) return
    const next = () => {
      try { this.blip() } catch { /* No sound is fine too. */ }
      this.timer = setTimeout(next, 800 + Math.random() * 400)
    }
    this.timer = setTimeout(next, after)
  }

  private blip() {
    const audio = this.audio()
    if (!audio) return
    if (!this.out) {
      this.out = audio.createGain()
      this.out.connect(audio.destination)
    }
    const at = audio.currentTime + .01, pitch = pitches[this.count++ % pitches.length]
    const tone = audio.createOscillator(), loudness = audio.createGain()
    tone.type = 'sine'
    tone.frequency.setValueAtTime(pitch, at)
    tone.frequency.exponentialRampToValueAtTime(pitch * .72, at + length)
    loudness.gain.setValueAtTime(.0001, at)
    loudness.gain.exponentialRampToValueAtTime(.08, at + .02)
    loudness.gain.exponentialRampToValueAtTime(.0001, at + length)
    tone.connect(loudness).connect(this.out)
    tone.onended = () => loudness.disconnect()
    tone.start(at)
    tone.stop(at + length + .02)
  }

  stop() {
    clearTimeout(this.timer)
    this.timer = undefined
    const { out } = this
    this.out = undefined
    if (!out) return
    out.gain.setTargetAtTime(0, out.context.currentTime, .01)
    setTimeout(() => out.disconnect(), 120)
  }
}
