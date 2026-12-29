import { useEffect, useLayoutEffect, useRef, useSyncExternalStore } from 'react'
import { Dictation } from '../../../app/voice/dictation'
import { canListen } from '../../../app/voice/microphone'
import { useVoice } from '../../../app/voice/voice'
import { voiceReady } from '../../../screens/conversation/Voice'

export type DictationStatus = 'off' | 'starting' | 'listening'

/** Dictation for the shared box, with this app's own voice models. */
export function useDictation({ agentId = '', enabled, onText, currentText }: {
  agentId?: string; enabled: boolean; onText: (text: string) => void; currentText: () => string
}) {
  const now = useRef({ onText, currentText })
  now.current = { onText, currentText }
  // The next words can come before the box shows the last ones.
  const ahead = useRef<string>(undefined)
  useLayoutEffect(() => { ahead.current = undefined })
  const made = useRef<Dictation>(undefined)
  const dictation = made.current ??= new Dictation(agentId, () => ahead.current ?? now.current.currentText(), text => {
    ahead.current = text
    now.current.onText(text)
  })
  const state = useSyncExternalStore(dictation.subscribe, dictation.get)
  const supported = !!useVoice()?.available && canListen() && enabled
  useEffect(() => dictation.close, [dictation])
  useEffect(() => { if (!enabled) dictation.close() }, [enabled, dictation])
  useEffect(() => {
    if (!state.on) return
    function key(e: KeyboardEvent) {
      if (e.key !== 'Escape' || e.defaultPrevented) return
      e.preventDefault()
      dictation.stop()
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [state.on, dictation])
  const listeningSince = state.on ? state.since : undefined
  return {
    supported, active: state.on, listeningSince,
    status: (!state.on ? 'off' : listeningSince ? 'listening' : 'starting') as DictationStatus,
    error: state.on ? undefined : state.error, tidying: !state.on && !!state.tidying,
    start(_draft: string) { if (voiceReady()) void dictation.start() },
    /** The box is the owner's again. What was heard so far stays in it. */
    stop: dictation.close,
    /** Stop listening, but wait for the last words. */
    finish: dictation.stop,
    /** The same, and then what the box holds. */
    settle: () => dictation.finish().then(dictation.text),
  }
}
