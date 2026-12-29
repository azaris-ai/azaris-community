import { useSyncExternalStore } from 'react'
import { toastError } from '../../ui/Toast'
import { Player } from './player'
import { spokenPieces } from './speechText'
import { leaveTurn, takeTurn } from './turn'
import { speak, type TryVoice } from './voice'

// Reads one text aloud: a reply, or a try of a voice.

type Reading = { id: string; speaking: boolean }
let reading: Reading | undefined
let player: Player | undefined
const listeners = new Set<() => void>()

function set(next?: Reading) {
  reading = next
  listeners.forEach(update => update())
}

export function stopReading() {
  player?.close()
  player = undefined
  leaveTurn(stopReading)
  if (reading) set()
}

export function readAloud(id: string, text: string, agent: string, voice?: TryVoice) {
  const pieces = spokenPieces(text)
  stopReading()
  takeTurn(stopReading)
  if (!pieces.length) return toastError('There is nothing to read aloud here')
  player = new Player((piece, signal) => speak(piece, agent, { ...voice, signal }), {
    onSay: () => { if (!reading?.speaking) set({ id, speaking: true }) },
    onIdle: error => {
      stopReading()
      if (error) toastError('Couldn’t read this aloud', error)
    },
  })
  set({ id, speaking: false })
  player.open()
  player.say(pieces)
}

/** Whether this text is being read: 'soon' while its sound is made. */
export const useReading = (id: string) => useSyncExternalStore(
  update => { listeners.add(update); return () => { listeners.delete(update) } },
  () => reading?.id !== id ? undefined : reading.speaking ? 'now' : 'soon')
