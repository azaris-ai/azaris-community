import type { ReactNode } from 'react'
import { SecretRequestCard } from '@/app/_components/secret-request-card'
import { TopicBar } from '@/app/_components/shell2/topic-bar'
import type { AzarisState } from '@/app/app/azaris/azaris-orb'
import { AzarisSurface } from '@/app/app/azaris/azaris-surface'
import { PhoneCockpit } from '@/app/app/azaris/phone-cockpit'
import { useSpeakCockpitLayout } from '@/app/app/azaris/use-immersive-speak'
import { useSpokenLevel } from '@/app/app/azaris/use-spoken-level'
import { VoiceBar } from '@/app/app/azaris/voice-bar'
import type { VoiceStatus } from '@/app/app/azaris/voice-status'
import type { ChatMessage } from '@/lib/chat-types'
import { pendingSecretRequest } from '@/lib/secret-requests'
import type { Agent } from '../../api/types'
import { leaveChat, startChat } from '../../app/openChat'
import { useSpeakWait } from '../../app/preferences'
import { navigate, speakPath } from '../../app/router'
import type { Talk } from '../../app/voice/talk'
import { useVoice } from '../../app/voice/voice'
import { sharedAgent } from './sharedAgent'
import { useTalkState } from './Voice'
import '../../../shared/app/app/azaris/azaris.css'
import '../../fonts/jetbrains-mono.css'

type Props = {
  talk: Talk | undefined
  agent: Agent
  chat: string
  messages: ChatMessage[]
  /** Why the last reply failed. */
  error?: string
  /** Why nobody can speak here. */
  unsupported?: string
  onStart: () => void
  onExit: () => void
  /** The chat, in the drawer. */
  children: ReactNode
}

const seconds = (ms: number) => (ms / 1000).toFixed(1) + 'S'

/** The chat out loud, on the whole screen. */
export default function Cockpit({ talk, agent, chat, messages, error, unsupported, onStart, onExit, children }: Props) {
  const phone = useSpeakCockpitLayout() === 'phone'
  const state = useTalkState(talk)
  const voice = useVoice()
  const chosen = useSpeakWait()
  const status: VoiceStatus = !state || state.phase === 'paused' ? 'off' : state.phase
  const on = status !== 'off'
  const orb: AzarisState = status === 'thinking' ? 'thinking' : status === 'speaking' ? 'talking' : 'idle'
  const level = useSpokenLevel(orb === 'talking' ? 'talking' : 'idle')
  const secret = pendingSecretRequest(messages)
  const wait = chosen === 'auto' ? -1 : chosen === 'manual' ? 0 : Number(chosen)
  const own = voice?.own.some(v => v.id === (voice.agents[agent.id] ?? voice.usual).voice)
  const { color } = sharedAgent(agent)
  const shared = {
    agentName: agent.name, color, state: orb, audioLevel: level, sessionId: chat, voiceStatus: status, onExit,
    readouts: [
      { label: 'PATH', value: own ? 'ELEVENLABS' : 'LOCAL' },
      { label: 'INPUT', value: 'PARAKEET' },
      { label: 'WAIT', value: wait < 0 ? 'AUTO' : wait ? seconds(wait) : 'MANUAL' },
      { label: 'TURNS', value: String(messages.filter(m => m.role === 'user').length) },
      { label: 'LAST REPLY', value: state?.latency === undefined ? '—' : seconds(state.latency) },
    ],
    bar: <>
      {secret && <div className="px-3 pt-2 pb-1"><SecretRequestCard agentId={agent.id} request={secret}/></div>}
      <VoiceBar supported={!unsupported} unsupported={unsupported} status={status} interim={state?.interim ?? ''} userText={state?.said ?? ''}
        activityText={!on ? undefined : state?.note ?? (state?.muted ? 'Your microphone is muted. Stop and start again to talk.' : undefined)}
        error={state?.error ?? (on ? error : undefined) ?? null} onStart={onStart} onStop={() => talk?.end()} onFinishSpeaking={() => talk?.finish()}
        turnWaitMs={wait} orb={false} compact={phone}/>
    </>,
  }
  return <div className="tw h-full">
    {phone ? <PhoneCockpit {...shared} onOrbTap={unsupported ? undefined : on ? talk?.end : onStart}>{children}</PhoneCockpit>
      : <AzarisSurface {...shared}>
        <TopicBar agentId={agent.id} activeSessionKey={chat} onSelect={id => navigate(speakPath(agent.id, id))} onNewChat={() => startChat(agent.id)} onDeleted={id => leaveChat(agent.id, id)}/>
        {children}
      </AzarisSurface>}
  </div>
}
