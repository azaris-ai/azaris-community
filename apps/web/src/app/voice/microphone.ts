import { desktop } from '../desktop'
import type { Frame } from './listener'

/** Whether this browser lets a page listen at all. A page on a plain http
 * address that isn't this computer can't. */
export const canListen = () => !!navigator.mediaDevices?.getUserMedia && typeof AudioContext !== 'undefined' && typeof AudioWorkletNode !== 'undefined'

const mac = () => /Mac/.test(navigator.platform)
const systemSettings = 'In System Settings → Privacy & Security → Microphone, turn on Azaris, then quit Azaris and open it again.'

function refusal(error: unknown) {
  const name = error instanceof Error ? error.name : ''
  if (name === 'NotAllowedError' || name === 'SecurityError') return desktop()
    ? 'Azaris isn’t allowed to use the microphone.' + (mac() ? ' ' + systemSettings : ' Allow it in your computer’s privacy settings.')
    : 'Your browser is blocking the microphone. Allow it for this page with the icon beside the address, then try again.'
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'No microphone was found. Connect one and try again.'
  if (name === 'NotReadableError') return 'Another app is using the microphone, or it isn’t working. Check it and try again.'
  return 'The microphone couldn’t be started. Try again.'
}

const silence = () => 'Your microphone isn’t sending any sound. ' + (desktop() && mac() ? systemSettings
  : 'Check that it isn’t muted, and that your browser and computer are allowed to use it.')

export type Microphone = { rate: number; close: () => void }

/** Start listening. Call it from a click: the browser may ask first. `onLost`
 * gets the reason when the sound ends by itself. */
export async function openMicrophone(onFrame: (frame: Frame) => void, onLost: (reason: string) => void): Promise<Microphone> {
  const audio = new AudioContext()
  let tracks: MediaStreamTrack[] = [], open = true
  function close() {
    open = false
    tracks.forEach(track => track.stop())
    void audio.close().catch(() => {})
  }
  try {
    void audio.resume().catch(() => {})
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } })
    tracks = stream.getTracks()
    await audio.audioWorklet.addModule('/voice-capture.js')
    const capture = new AudioWorkletNode(audio, 'voice-capture', { channelCount: 1, channelCountMode: 'explicit' })
    // A Mac that hasn't allowed the app gives it a microphone of zeros.
    let zeros = 0
    capture.port.onmessage = ({ data }: MessageEvent<Frame>) => {
      if (!open) return
      if (zeros >= 0) {
        zeros = data.level ? -1 : zeros + 1
        if (zeros > 160) { close(); return onLost(silence()) }
      }
      onFrame(data)
    }
    tracks.forEach(track => { track.onended = () => { if (open) { close(); onLost('The microphone was disconnected.') } } })
    audio.createMediaStreamSource(stream).connect(capture).connect(audio.destination) // it makes no sound of its own
  } catch (error) {
    close()
    throw Error(refusal(error), { cause: error })
  }
  return { rate: audio.sampleRate, close }
}
