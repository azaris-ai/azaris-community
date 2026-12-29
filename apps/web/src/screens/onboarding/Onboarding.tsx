import { useEffect, useRef, useState } from 'react'
import { ArrowRight, Check, FolderDown } from 'lucide-react'
import { agentTints } from '@azaris/ui/agent-face'
import { BootStep } from '@/app/_components/onboarding/boot-step'
import { NameStep } from '@/app/_components/onboarding/name-step'
import { EmblemTile, OnboardingChrome, StepBody, StepButton, StepNote, StepTitle } from '@/app/_components/onboarding/step-chrome'
import type { Agent, Status } from '../../api/types'
import { powerAgent, readStatus, updateAgent } from '../../app/store'
import { AgentAvatar } from '../../frame/AgentAvatar'
import { CountNote } from '../../frame/CountNotice'
import { reason } from '../settings/ConnectDialogs'
import { billing, useSetup } from '../settings/connection'
import { ImportAgent } from '../settings/ImportAgent'
import { dots, saveProgress, type GuideStep, type Step } from './firstRun'
import { ModelStep } from './ModelStep'
import './onboarding.css'

type Props = { agent: Agent; status: Status; initial: GuideStep; onDone: () => void }

/** The first agent's setup: its name, what it thinks with, and its start. */
export function Onboarding({ agent, status, initial, onDone }: Props) {
  const [step, setStep] = useState(initial)
  // It starts with the first sign-in, while the owner still looks around.
  const since = useRef(Date.now())
  function go(next: GuideStep) {
    saveProgress(next)
    setStep(next)
  }
  function finish(next: Step) {
    saveProgress(next)
    onDone()
  }
  return <div className="tw ob"><OnboardingChrome
    brand={<span className="ob-brand"><span><img src="/azaris.svg" alt="" width={32} height={32}/></span><b>AZARIS</b></span>}
    step={dots.indexOf(step === 'import' ? 'agent' : step)} steps={dots.length} onStep={i => go(dots[i] as GuideStep)}
    action={<button type="button" className="ob-skip" onClick={() => finish('done')}>Skip<span> setup</span></button>}>
    <div className="flex flex-1 flex-col" key={step}>
      {step === 'agent' && <AgentStep agent={agent} onNext={importing => go(importing ? 'import' : 'model')}/>}
      {step === 'import' && <ImportStep agent={agent} onNext={() => go('model')}/>}
      {step === 'model' && <ModelStep agent={agent} onConnected={() => { since.current = Date.now(); void readStatus(agent.id) }} onContinue={() => go('start')}/>}
      {step === 'start' && <StartStep agent={agent} status={status} from={since.current} onReady={() => finish('channels')} onModel={() => go('model')}/>}
    </div>
  </OnboardingChrome></div>
}

/** Enough to choose from without a wall of colours. The rest is in Settings. */
const colors = ['blue', 'violet', 'pink', 'red', 'orange', 'yellow', 'green', 'teal', 'slate'].flatMap(name => agentTints.filter(t => t.name === name))
  .map(t => ({ id: t.color, name: t.name[0].toUpperCase() + t.name.slice(1), swatch: `linear-gradient(${t.top}, ${t.bottom})` }))

function AgentStep({ agent, onNext }: { agent: Agent; onNext: (importing: boolean) => void }) {
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  async function create(name: string, color: string, importing: boolean) {
    setSaving(true)
    setError('')
    try {
      if (name !== agent.name || color !== agent.color) await updateAgent(agent.id, name, color)
      onNext(importing)
    } catch (e) {
      setError(reason(e))
      setSaving(false)
    }
  }
  // An agent nobody named yet carries the name it was made with.
  return <NameStep initialName={agent.name === 'Atlas' ? 'Azaris' : agent.name} initialColor={agent.color.toLowerCase()} colors={colors} saving={saving} error={error}
    face={color => <AgentAvatar agent={{ ...agent, color: color ?? agent.color }} size={92} radius={26}/>}
    importLine="Already have a Hermes agent?" onCreate={(name, { color, importing }) => void create(name, color ?? agent.color, importing)}><CountNote/></NameStep>
}

function ImportStep({ agent, onNext }: { agent: Agent; onNext: () => void }) {
  const [imported, setImported] = useState(false)
  const [busy, setBusy] = useState(false)
  return <StepBody wide>
    <EmblemTile><FolderDown className="size-9"/></EmblemTile>
    <StepTitle className="mt-6" title={`Bring your agent over to ${agent.name}`} sub="Two steps: pack it up where it runs now, then drop the file here."/>
    <div className="ob-import"><ImportAgent agent={agent} onBusy={setBusy} onImported={() => setImported(true)}/></div>
    {imported ? <StepButton disabled={busy} onClick={onNext}><Check/>Continue with {agent.name}<ArrowRight/></StepButton>
      : !busy && <StepNote><button type="button" onClick={onNext}>I’ll do this later</button> It’s under Files whenever you want it.</StepNote>}
  </StepBody>
}

const stages = [
  { label: 'Starting its computer', at: 0 },
  { label: 'Loading its profile, memory and tools', at: 8 },
  { label: 'Coming online', at: 20 },
]
const tips = [
  'Next: choose where you want to text it.',
  'It remembers what matters. You can read and edit what it knows under Memories.',
  'It keeps working when this window is closed, as long as this computer is on.',
]

function StartStep({ agent, status, from, onReady, onModel }: { agent: Agent; status: Status; from: number; onReady: () => void; onModel: () => void }) {
  const { config, read } = useSetup(agent.id)
  const [since, setSince] = useState(from)
  const [retrying, setRetrying] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => { if (status.connected) onReady() }, [status.connected])
  // The page reads the status again and again while the agent starts.
  useEffect(() => { void readStatus(agent.id) }, [])

  const why = error || (config?.state === 'error' ? config.error || 'It didn’t come online.' : '')
  async function again() {
    setRetrying(true)
    setError('')
    try {
      await powerAgent(agent, 'restart')
      setSince(Date.now())
    } catch (e) { setError(reason(e)) }
    await read()
    setRetrying(false)
  }
  return <BootStep name={agent.name} face={<AgentAvatar agent={agent} size={96} radius={27}/>} since={since} stages={stages} tips={tips}
    sub={(config?.configured ? `Thinking with ${billing(config.provider).replace('Your', 'your')}. ` : '') + 'This takes about a minute, and then the app opens by itself.'}
    failure={why ? { sub: 'Try again. If it keeps failing, choose another AI.', reason: why } : null}
    retrying={retrying} onRetry={() => void again()} onOtherAi={onModel}/>
}
