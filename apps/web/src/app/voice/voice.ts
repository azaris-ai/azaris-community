import { useEffect, useSyncExternalStore } from 'react'
import { agentFetch, ApiError, get, post } from '../../api/client'
import { toast } from '../../ui/Toast'
import { getState, onLive, useStore } from '../store'

// Voice as the server has it: whether it can be used here, how far the
// download of its two models is, and how each agent talks.

export type VoicePrefs = {
  language: string
  /** One of `voices`, one of `own`, or '' for the language's first. */
  voice: string
  replies: 'quick' | 'full'
  progress: 'brief' | 'thoughts' | 'off'
  thinking: 'auto' | 'none' | 'low' | 'medium' | 'high'
  words: string[]
}

/** A voice of the owner's own at ElevenLabs. Its key stays on the server. */
export type OwnVoice = { id: string; name: string; voiceId: string; speed: number }

export type VoiceInfo = {
  available: boolean
  /** Why it isn't. */
  reason?: string
  state: 'off' | 'downloading' | 'ready' | 'failed'
  done: number
  total: number
  error?: string
  voices: { id: string; name: string; language: string }[]
  languages: { code: string; name: string; label: string }[]
  own: OwnVoice[]
  usual: VoicePrefs
  /** By agent. One that isn't here talks as usual. */
  agents: Record<string, VoicePrefs>
}

let info: VoiceInfo | undefined
let failed = false
let users = 0
let poll: ReturnType<typeof setTimeout> | undefined
let unlisten: (() => void) | undefined
const listeners = new Set<() => void>()

function set(next: VoiceInfo) {
  if (info?.state === 'downloading' && next.state === 'ready' && !asking) toast({ title: 'Voice is ready', text: 'Press the microphone to dictate, or the waveform to talk.' })
  info = next
  failed = false
  listeners.forEach(update => update())
  clearTimeout(poll)
  if (next.state === 'downloading' && users) poll = setTimeout(() => void loadVoice(), 1000)
}

export async function loadVoice() {
  try { set(await get<VoiceInfo>('/api/voice')) }
  catch {
    failed = true
    clearTimeout(poll)
    if (users && info?.state === 'downloading') poll = setTimeout(() => void loadVoice(), 3000)
  }
}

export type VoiceChange = { action: 'install' | 'remove' } | { action: 'choose'; agent: string; prefs: VoicePrefs }
  | { action: 'own'; own: Omit<OwnVoice, 'id'> & { id?: string; key: string } } | { action: 'forget'; own: { id: string } }

export async function changeVoice(change: VoiceChange) {
  set(await post<VoiceInfo>('/api/voice', change))
}

/** Have the models loaded by the time somebody has said something. */
export const warmVoice = (agent: string) => void post('/api/voice', { action: 'warm', agent }).catch(() => {})

function subscribe(update: () => void) {
  listeners.add(update)
  if (++users === 1) unlisten = onLive(event => { if (event.type === 'voice') void loadVoice() })
  return () => {
    listeners.delete(update)
    if (--users) return
    unlisten?.()
    clearTimeout(poll)
  }
}

/** Only a workspace that runs its own agents has voice. */
export function useVoice(): VoiceInfo | undefined {
  const managed = useStore(s => s.mode === 'managed' && !s.onDevice)
  const offline = useStore(s => s.offline)
  const now = useSyncExternalStore(subscribe, () => info)
  useEffect(() => {
    if (managed && !offline && (!info || failed || info.state === 'downloading')) void loadVoice()
  }, [managed, offline])
  return managed ? now : undefined
}

export const voiceNow = () => getState().mode === 'managed' ? info : undefined
export const voicePrefs = (agent: string) => info?.agents[agent] ?? info?.usual

async function answer(response: Response) {
  if (response.ok) return response
  const body = await response.json().catch(() => undefined)
  if (body?.code === 'voice_off') void loadVoice()
  throw new ApiError(typeof body?.error === 'string' ? body.error : 'Voice didn’t answer. Try again.', response.status, body)
}

/** Write down what was said. */
export async function hear(samples: Int16Array, rate: number, agent: string) {
  const response = await answer(await agentFetch('/api/voice/hear?rate=' + rate, {
    method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, agent,
    body: new Uint8Array(samples.buffer as ArrayBuffer, samples.byteOffset, samples.byteLength),
  }))
  return ((await response.json()) as { text: string }).text
}

/** What was dictated without its filler words, or as it was. */
export const tidy = async (text: string, agent: string, signal: AbortSignal) =>
  (await post<{ text: string }>('/api/voice/tidy', { text }, { agent, signal })).text

/** Try a voice before an agent has it. */
export type TryVoice = { voice?: string; language?: string }

/** The sound of a sentence, as a WAV file. */
export async function speak(text: string, agent: string, { signal, ...voice }: TryVoice & { signal?: AbortSignal } = {}) {
  const response = await answer(await agentFetch('/api/voice/speak', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, signal, body: JSON.stringify({ text, agent, ...voice }),
  }))
  return response.arrayBuffer()
}

// The window that explains the download. It opens when somebody first wants
// to talk.
let asking = false
export function askForVoice(open: boolean) {
  asking = open
  listeners.forEach(update => update())
}
export const useVoiceSetup = () => useSyncExternalStore(subscribe, () => asking)

export function resetVoiceForTests() {
  info = undefined
  failed = asking = false
  clearTimeout(poll)
}
