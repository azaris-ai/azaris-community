import { lazy, Suspense, useState, useSyncExternalStore } from 'react'
import { CallPill } from '@/app/app/azaris/call-pill'
import { useWakeLock } from '@/app/app/azaris/use-wake-lock'
import { LoaderCircle, Square, Volume2 } from 'lucide-react'
import type { Agent } from '../../api/types'
import type { Talk, TalkState } from '../../app/voice/talk'
import { readAloud, stopReading, useReading } from '../../app/voice/reader'
import { askForVoice, useVoice, useVoiceSetup, voiceNow } from '../../app/voice/voice'
import { downloadSize, VoiceDownload } from '../../app/voice/VoiceDownload'
import { Button, Dialog, DialogClose, DialogDescription, DialogFooter, DialogHeader, DialogTitle, SkeletonLines } from '../../ui'
import { sharedAgent } from './sharedAgent'
import './voice.css'

const Choices = lazy(() => import('../settings/VoiceCard').then(m => ({ default: m.Choices })))

/** Whether voice can be used right away. If not, it says what that takes. */
export function voiceReady() {
  if (voiceNow()?.state === 'ready') return true
  askForVoice(true)
  return false
}

/** What the conversation is doing, and its buttons, over the chat. */
export function TalkPill({ talk, agent, onExpand }: { talk: Talk; agent: Agent; onExpand: () => void }) {
  const { phase, muted, silent, manual, interim, since, note, error } = useTalkState(talk)!
  const voice = useVoice()
  const [settings, setSettings] = useState(false)
  return <>
    <CallPill agent={sharedAgent(agent)} phase={muted && phase === 'listening' ? 'muted' : phase} muted={muted} since={since ?? null} note={note} error={error}
      canSend={manual && phase === 'listening' && !!interim} onSend={() => talk.finish()} onToggleMute={() => talk.mute(!muted)}
      speakerOff={silent} onToggleSpeaker={() => talk.silence(!silent)} onExpand={onExpand} onResume={() => void talk.resume()} onEnd={talk.end}
      quickReplies={(voice?.agents[agent.id] ?? voice?.usual)?.replies === 'quick'} onOpenSettings={() => setSettings(true)}/>
    {settings && voice && <Dialog onClose={() => setSettings(false)} label="Voice settings">
      <DialogClose onClose={() => setSettings(false)}/>
      <Suspense fallback={<SkeletonLines label="Loading voice"/>}><div className="tw"><Choices agent={agent} voice={voice} onLeave={() => setSettings(false)}/></div></Suspense>
    </Dialog>}
  </>
}

const nothing = () => () => {}

/** What the conversation is doing. The screen stays on meanwhile. */
export function useTalkState(talk: Talk | undefined): TalkState | undefined {
  const state = useSyncExternalStore(talk?.subscribe ?? nothing, () => talk?.get())
  useWakeLock(!!state && state.phase !== 'paused')
  return state
}

/** Under a reply: have it read out. */
export function ListenButton({ id, text, agent }: { id: string; text: string; agent: string }) {
  const voice = useVoice()
  const playing = useReading(id)
  if (!voice?.available) return null
  return <button type="button" data-playing={playing} className="flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-muted-foreground/70 transition-colors hover:bg-muted/40 hover:text-foreground data-playing:text-foreground"
    onClick={() => playing ? stopReading() : voiceReady() && readAloud(id, text, agent)}>
    {playing === 'soon' ? <LoaderCircle className="size-3 animate-spin"/> : playing ? <Square className="size-2.5 fill-current"/> : <Volume2 className="size-3"/>}{playing ? 'Stop' : 'Listen'}</button>
}

/** Opens when somebody wants to talk and the models aren't here yet. */
export function VoiceSetup() {
  const voice = useVoice()
  const open = useVoiceSetup()
  const close = () => askForVoice(false)
  if (!open || !voice?.available) return null
  const ready = voice.state === 'ready'
  return <Dialog onClose={close} label="Set up voice">
    <DialogClose onClose={close}/>
    <DialogHeader><DialogTitle>{ready ? 'Voice is ready' : 'Talk with your agents'}</DialogTitle></DialogHeader>
    <DialogDescription>{ready ? 'Press the microphone to dictate a message, or the waveform to have a conversation. Choose each agent’s voice in its settings.'
      : `Dictate messages, have replies read aloud, or talk back and forth. This needs two voice models, downloaded once from Hugging Face (${downloadSize(voice)}).`}</DialogDescription>
    {!ready && <DialogDescription className="cv-setup-more">The models run where Azaris runs, so your voice is never sent to another company. The words you say go to your AI model, the same as when you type them.</DialogDescription>}
    {ready ? <DialogFooter><Button onClick={close}>Done</Button></DialogFooter> : <VoiceDownload voice={voice} onLater={close}/>}
  </Dialog>
}
