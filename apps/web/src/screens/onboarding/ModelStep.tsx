import { useState } from 'react'
import { AiStep, type AiKey, type AiPlan } from '@/app/_components/onboarding/ai-step'
import type { Agent } from '../../api/types'
import { AgentAvatar } from '../../frame/AgentAvatar'
import { ModelMark } from '../../ModelMark'
import { Skeleton } from '../../ui'
import { KeyHint, keySites, PlanDialog, reason } from '../settings/ConnectDialogs'
import { billing, connectKey, readPlan, saveSetup, useSetup, type SetupConfig } from '../settings/connection'
import { NativePlanDialog } from '../settings/NativePlan'

type PlanName = 'chatgpt' | 'claude-plan' | 'supergrok'

/** The plans an agent can run on, and which of a company's plans count. */
const plans: { id: PlanName; name: string; line: string }[] = [
  { id: 'chatgpt', name: 'ChatGPT', line: 'Plus, Pro or Business' },
  { id: 'claude-plan', name: 'Claude', line: 'Pro or Max' },
  { id: 'supergrok', name: 'Grok', line: 'SuperGrok or X Premium+' },
]
const keys = [['openai', 'OpenAI'], ['anthropic', 'Claude'], ['xai', 'xAI'], ['openrouter', 'OpenRouter']]
const codes = (id: PlanName) => id === 'chatgpt' || id === 'supergrok'

/** Which AI the agent thinks with. The guided setup stays here after the
 * first sign-in, for another plan. A later agent's chat opens right away. */
export function ModelStep({ agent, onConnected, onContinue }: { agent: Agent; onConnected?: () => void; onContinue?: () => void }) {
  const { config, failed, read, setConfig } = useSetup(agent.id)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [signIn, setSignIn] = useState<PlanName>()
  const { name } = agent
  const saved = (id: string) => !!config?.providers.find(p => p.id === id)?.saved
  const used = (id: string) => !!config?.configured && config.provider === id

  function took(next?: SetupConfig) {
    if (next) setConfig(next)
    else void read()
    onConnected?.()
  }
  async function use(id: PlanName) {
    setBusy(id)
    setError('')
    try { took(await saveSetup({ provider: id })) } catch (e) { setError(reason(e)) }
    setBusy('')
  }
  async function pick(id: PlanName) {
    setError('')
    if (saved(id)) return use(id)
    // Signed in for another agent, and not in this one's list yet.
    if (codes(id)) {
      setBusy(id)
      const known = await readPlan(id as 'chatgpt').catch(() => undefined)
      setBusy('')
      if (known?.connected) return use(id)
    }
    setSignIn(id)
  }
  async function connect(id: string, key: string) {
    const provider = config!.providers.find(p => p.id === id)!
    try {
      took(await (key ? connectKey(provider, key) : saveSetup({ provider: id })))
      return null
    } catch (e) { return reason(e) }
  }

  const offered = (id: string) => config?.providers.some(p => p.id === id)
  return <>
    <div className="tw flex min-h-full flex-1 flex-col"><AiStep key={config ? 'ready' : 'waiting'} name={name} face={<AgentAvatar agent={agent} size={64} radius={18}/>}
      plans={plans.filter(p => offered(p.id)).map((p): AiPlan => ({ ...p, mark: <ModelMark provider={p.id} size={24}/>, signedIn: saved(p.id), inUse: used(p.id) }))}
      keys={keys.filter(([id]) => offered(id)).map(([id, label]): AiKey => ({
        id, name: label, mark: <ModelMark provider={id} size={16}/>, placeholder: keySites[id].prefix, saved: saved(id), inUse: used(id),
        hint: <KeyHint provider={config!.providers.find(p => p.id === id)!}/>,
      }))}
      busy={busy} error={error} onPlan={id => void pick(id as PlanName)} onKey={connect} onContinue={onContinue}
      note={config?.configured && <>{name} is starting on {billing(config.provider).replace('Your', 'your')}.</>}
      fallback={config ? undefined : failed ? <p className="text-center text-[12.5px] text-muted-foreground">The choices couldn’t be loaded. <button type="button" className="font-medium text-foreground underline underline-offset-2" onClick={() => void read()}>Try again</button></p>
        : <div role="status" aria-label="Loading"><Skeleton style={{ height: 276, borderRadius: 18 }}/></div>}/></div>
    {signIn && (codes(signIn) ? <PlanDialog id={signIn as 'chatgpt'} onClose={() => setSignIn(undefined)} onConnected={() => { setSignIn(undefined); void use(signIn) }}/>
      : <NativePlanDialog name={name} onClose={() => setSignIn(undefined)} onConnected={() => { setSignIn(undefined); took() }}/>)}
  </>
}
