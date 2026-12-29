import { useState } from 'react'
import { QueryClientProvider } from '@tanstack/react-query'
import { AudioLines, Blocks, HardDrive, Sparkles, UserRound } from 'lucide-react'
import { ActionsPanel } from '@/app/app/settings/agent/actions-panel'
import { useSectionHash } from '@/app/app/settings/section-rail'
import { SettingsFrame, type SettingsPageSection } from '@/app/app/settings/settings-frame'
import { cn } from '@/lib/utils'
import type { Agent } from '../../api/types'
import { useAgentState } from '../../app/agentState'
import { queryClient } from '../../app/queryClient'
import { powerAgent, useAgent, useStatus, useStore, type Power } from '../../app/store'
import { AgentAvatar } from '../../frame/AgentAvatar'
import { AiModel, modelSummary, usePlans } from './AiModel'
import { AppsCard, useApps } from './AppsCard'
import { reason } from './ConnectDialogs'
import { useSetup, type SetupConfig } from './connection'
import { ProfileCard } from './ProfileCard'
import { StorageCard } from './StorageCard'
import { VoiceCard } from './VoiceCard'

/** Settings for the open agent. */
export default function AgentSettingsScreen() {
  const agent = useAgent()
  const managed = useStore(s => s.mode === 'managed')
  return <QueryClientProvider client={queryClient}><div className="tw h-full"><AgentSettings key={agent.id} agent={agent} managed={managed}/></div></QueryClientProvider>
}

function AgentSettings({ agent, managed }: { agent: Agent; managed: boolean }) {
  const { id, name } = agent
  const onDevice = useStore(s => !!s.onDevice)
  const several = useStore(s => s.agents.length > 1)
  const setup = useSetup(id)
  const signIns = managed && setup.config?.provider !== 'ollama'
  const { plans, reload } = usePlans(id, signIns)
  const access = useApps(id, managed)
  // With one agent and nothing switched off there is nothing to decide.
  const showApps = managed && (several || !!access.apps?.some(app => !app.on))
  const state = useSettingsState(agent, setup.config)
  const sections: SettingsPageSection<string>[] = [
    { id: 'ai-model', label: 'AI model', icon: Sparkles, blurb: `The AI ${name} thinks with.`, summary: modelSummary(setup.config, setup.config?.provider === 'chatgpt' && !!plans.chatgpt?.expired),
      content: <AiModel agent={agent} setup={setup} plans={plans} reloadPlans={reload}/> },
    { id: 'profile', label: 'Profile', icon: UserRound, blurb: `${name}’s name, look and instructions.`, content: <ProfileCard agent={agent}/> },
    ...showApps ? [{ id: 'apps', label: 'Apps & tools', icon: Blocks, blurb: `What ${name} can use when it works for you.`, lazy: true, content: <AppsCard agent={agent} access={access}/> }] : [],
    ...managed && !onDevice ? [{ id: 'voice', label: 'Voice', icon: AudioLines, blurb: `How ${name} sounds and listens.`, lazy: true, content: <VoiceCard agent={agent}/> }] : [],
    ...managed ? [{ id: 'storage', label: 'Storage', icon: HardDrive, blurb: `What’s using ${name}’s disk, and how to free up space.`, lazy: true, content: <StorageCard agent={agent}/> }] : [],
  ]
  const [section, setSection] = useSectionHash(sections.map(s => s.id), 'ai-model')
  return <SettingsFrame prefix="agent" label="Agent settings sections" name={name} suffix=" settings"
    avatar={<AgentAvatar agent={agent} size={56} radius={18}/>} badge={id === 'default' ? 'Main' : agent.label}
    status={<><span className={cn('size-1.5 rounded-full', dots[state.dot])}/>{state.label}</>}
    actions={managed && <Actions agent={agent} state={state} setup={setup.config} onConnect={() => setSection('ai-model')}/>}
    sections={sections} section={section} onSection={setSection}/>
}

const dots = { running: 'bg-emerald-400', busy: 'bg-amber-400 animate-pulse', failed: 'bg-red-400', off: 'bg-zinc-500' }
type State = { dot: keyof typeof dots; label: string }

function useSettingsState(agent: Agent, setup?: SetupConfig): State {
  const { state, label } = useAgentState(agent)
  const status = useStatus()
  if (status?.mode === 'replay') return { dot: 'running', label: 'Demo' }
  if (setup?.managed && !setup.configured && state !== 'offline') return { dot: 'off', label: 'Not started yet' }
  return { label, dot: state === 'running' ? 'running' : state === 'failed' ? 'failed' : state === 'stopped' || state === 'idle' || state === 'offline' ? 'off' : 'busy' }
}

function Actions({ agent, state, setup, onConnect }: { agent: Agent; state: State; setup?: SetupConfig; onConnect: () => void }) {
  const [doing, setDoing] = useState<Power | null>(null)
  const [error, setError] = useState('')
  async function run(action: Power) {
    setDoing(action)
    setError('')
    try { await powerAgent(agent, action) } catch (e) { setError(reason(e)) }
    setDoing(null)
  }
  return <ActionsPanel live={state.dot === 'running'} pending={doing} busy={!!doing || state.dot === 'busy'} canStart={!!setup?.configured} onAction={action => void run(action)}
    onConnectProvider={setup && !setup.configured ? onConnect : undefined} error={error}/>
}
