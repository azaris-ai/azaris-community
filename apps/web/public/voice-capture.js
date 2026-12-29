// Runs beside the page's own work and hands over the microphone's sound in
// pieces of 32 ms, as 16-bit samples with how loud each piece was.
class VoiceCapture extends AudioWorkletProcessor {
  constructor() {
    super()
    this.size = Math.round(sampleRate * .032)
    this.next()
  }
  next() {
    this.samples = new Int16Array(this.size)
    this.at = 0
    this.sum = 0
  }
  process([[channel]]) {
    if (!channel) return true
    for (const value of channel) {
      const v = Math.max(-1, Math.min(1, value))
      this.samples[this.at++] = Math.round(v * 32767)
      this.sum += v * v
      if (this.at < this.size) continue
      this.port.postMessage({ samples: this.samples, level: Math.sqrt(this.sum / this.size) }, [this.samples.buffer])
      this.next()
    }
    return true
  }
}
registerProcessor('voice-capture', VoiceCapture)
