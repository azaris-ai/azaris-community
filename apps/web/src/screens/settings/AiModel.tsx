import { useEffect, useState } from 'react'
import { limitName, readingAge, resetIn } from '@/lib/usage-plans'
import { LoaderCircle, RefreshCw } from 'lucide-react'
import { ModelPicker } from '@/app/_components/model-picker'
import {
  ChatGPTPlanCard, EffortRow, ExpiredSignIn, FastModeRow, KeysLine, ModelRow, PlanRow, SETTINGS_BUTTON_SM, SETTINGS_LINK, SettingsError,
  SourceState, UsageAge, UsageMeter, UseForAllButton,
} from '@/app/app/settings/ai-model-parts'
import { agentEffort, effortLabel, offeredEfforts, type Effort } from '@/lib/chat-effort'
import { queryKeys } from '@/lib/query-keys'
import type { Agent } from '../../api/types'
import { queryClient } from '../../app/queryClient'
import { onLive } from '../../app/store'
import { ModelMark } from '../../ModelMark'
import { Skeleton, toast } from '../../ui'
import { useAccounts } from '../usage/accounts'
import { KeyDialog, LimitsDialog, PlanDialog, reason } from './ConnectDialogs'
import {
  applyToAll, billing, chatgptUsage, disconnectPlan, followMain, forgetKey, isPlan, keyName, keyProviders, readPlan, readShared,
  saveEffort, saveFast, saveSetup, shortName, type Plan, type PlanId, type Provider, type SetupConfig, type Shared, type useSetup,
} from './connection'
import { joinNames } from '@/app/app/settings/agent/apps-panel'
import { NativePlan } from './NativePlan'

type Setup = ReturnType<typeof useSetup>

/** What the rail says about the connection. */
export function modelSummary(config: SetupConfig | undefined, expired: boolean) {
  if (!config || (!config.managed && !config.configured)) return
  if (!config.managed) return { label: 'External', missing: false }
  if (!config.configured) return { label: 'Not connected', missing: true }
  if (expired) return { label: 'Sign-in expired', missing: true }
  return { label: config.following ? 'Same as main' : shortName(config.provider), missing: false }
}

/** The two plans that sign in with a code, read again when the agent changes. */
export function usePlans(agent: string, managed: boolean) {
  const [plans, setPlans] = useState<Partial<Record<PlanId, Plan>>>({})
  const [round, again] = useState(0)
  useEffect(() => {
    if (!managed) return
    const controller = new AbortController()
    for (const id of ['chatgpt', 'supergrok'] as const) {
      readPlan(id, controller.signal).then(plan => setPlans(all => ({ ...all, [id]: plan })), () => {})
    }
    return () => controller.abort()
  }, [agent, managed, round])
  useEffect(() => onLive(event => { if (event.type === 'agent' && event.agent === agent) again(n => n + 1) }), [agent])
  return { plans, reload: () => again(n => n + 1) }
}

export function AiModel({ agent, setup, plans, reloadPlans }: { agent: Agent; setup: Setup; plans: Partial<Record<PlanId, Plan>>; reloadPlans: () => void }) {
  const { config, failed, setConfig, read } = setup
  const { name } = agent
  const [busy, setBusy] = useState('')
  const [connect, setConnect] = useState<PlanId | Provider>()
  const [error, setError] = useState('')
  const [shared, setShared] = useState<Shared>()

  const managed = !!config?.managed && config.provider !== 'ollama'
  useEffect(() => {
    if (!managed) return
    const controller = new AbortController()
    readShared(controller.signal).then(setShared, () => {})
    return () => controller.abort()
  }, [managed, config?.provider, config?.following])

  if (!config) return failed
    ? <button type="button" className={SETTINGS_LINK} onClick={() => void read()}><RefreshCw className="size-3.5"/>Couldn’t load the AI model. Try again</button>
    : <div role="status" aria-label="Loading the AI model" className="space-y-4"><Skeleton style={{ height: 130 }}/><Skeleton style={{ height: 40 }}/></div>
  if (!managed) return <Fixed config={config}/>

  /** Do one thing, show what it answered, and say how it lands. */
  async function run(what: string, work: () => Promise<SetupConfig | void>, say: (config: SetupConfig) => { title: string; text?: string } | undefined) {
    if (busy) return
    setBusy(what)
    setError('')
    try {
      const next = await work() || undefined
      if (next) setConfig(next)
      const words = say(next ?? config!)
      if (words) toast(words)
      if (next?.state === 'error') setError(next.error || `${name} couldn’t start with this model.`)
    } catch (e) { setError(reason(e)) }
    setBusy('')
    reloadPlans()
    void read()
    void queryClient.invalidateQueries({ queryKey: queryKeys.providerModels(agent.id) })
  }
  const landing = (next: SetupConfig) => agent.status === 'stopped' ? `${name} uses it once you start it.` : next.pending ? `${name} switches once it finishes what it’s doing.`
    : next.state === 'starting' ? `Restarting ${name} now to apply it.` : `${name} uses it from the next message.`

  const followers = shared?.followers ?? []
  /** What a connection that is gone leaves behind. */
  const after = (id: string, next: SetupConfig) => {
    const who = joinNames([name, ...followers]), many = !!followers.length
    return config.provider !== id ? '' : next.configured ? `${who} ${many ? 'go' : 'goes'} on with ${billing(next.provider).replace('Your', 'your')}.`
      : `${who} ${many ? 'need' : 'needs'} another AI model to go on.`
  }
  const several = !!shared && shared.agents > 1
  const disconnect = (id: string) => {
    let still: string | undefined
    return run(id, async () => {
      const { config, message } = await disconnectPlan(id)
      still = message
      return config
    }, next => ({ title: shortName(id) + ' disconnected' + (several ? ' for all agents' : ''), text: still || after(id, next) }))
  }
  const connected = (id: string) => {
    setConnect(undefined)
    void run(id, () => saveSetup({ provider: id, model: config.provider === id ? config.model : '' }), next => ({ title: shortName(id) + ' connected', text: landing(next) }))
  }
  const expired = !!plans.chatgpt?.expired
  const onChatGPT = config.provider === 'chatgpt'
  const suffix = onChatGPT && expired ? ' · needs reconnect' : ''
  // The main agent's keys are not this one's to remove.
  const inherited = !!config.following
  const keys = keyProviders(config).map(p => inherited ? { ...p, saved: false } : p)
  const choosable = config.providers.some(p => p.saved)
  const effort = agentEffort(config.effort)
  const grok = plans.supergrok
  const canFollow = !!shared?.main && !config.following && shared.canFollow
  const followLink = canFollow && <button type="button" className={SETTINGS_LINK} disabled={!!busy} onClick={follow}>{busy === 'follow' && <LoaderCircle className="size-3.5 animate-spin"/>}Use main agent settings</button>

  return <section aria-label="AI model" className="@container space-y-4">
    {error && <SettingsError>{error}</SettingsError>}
    <div className="space-y-3">
      <ChatGPTCard plan={plans.chatgpt} busy={!!busy} onConnect={() => setConnect('chatgpt')} onDisconnect={() => void disconnect('chatgpt')}/>
      <PlanRow mark={<ModelMark provider="supergrok" badge/>} title="SuperGrok plan" state={<SourceState connected={!!grok?.connected || !!grok?.expired} expired={grok?.expired}/>} actions={<>
        <button type="button" className={SETTINGS_BUTTON_SM} disabled={!!busy || grok?.available === false} onClick={() => setConnect('supergrok')}>{grok?.connected ? 'Reconnect' : 'Connect Grok'}</button>
        {grok?.connected && <button type="button" className={SETTINGS_BUTTON_SM} disabled={!!busy} onClick={() => void disconnect('supergrok')}>Disconnect</button>}
      </>}>
        {grok?.connected ? <>{grok.account && <>Signed in as <span className="text-foreground">{grok.account}</span> · </>}Grok models run on your plan.</>
          : 'Have SuperGrok or X Premium+? Sign in and Grok models run on your plan.'}
      </PlanRow>
      {isPlan(config, 'claude-plan') && <NativePlan name={name} saved={!!config.providers.find(p => p.id === 'claude-plan')?.saved} busy={!!busy}
        onConnected={() => { void read(); toast({ title: 'Claude connected', text: `Restarting ${name} now to apply it.` }) }} onDisconnect={() => void disconnect('claude-plan')}/>}
    </div>
    {several && <p className="px-1 text-[12.5px] text-muted-foreground">All your agents share these plans. Each picks its own model.</p>}
    <KeysLine onFile={keys.filter(p => p.saved).map(keyRow)} offered={keys.filter(p => !p.saved).sort((a, b) => place(a) - place(b)).map(keyRow)} companies="Claude, xAI, OpenRouter and others"
      busy={!!busy} onAdd={id => setConnect(keys.find(p => p.id === id))} onRemove={id => void run(id, () => forgetKey(id), next => ({ title: keyName(id) + ' removed', text: after(id, next) }))}/>
    {config.configured || choosable ? <ModelRow agentName={name} picker={<ModelPicker agentId={agent.id} variant="field" disabled={!!busy} onSaved={() => { reloadPlans(); void read() }}/>}
      billing={!config.configured ? 'Pick a model to start ' + name : <>{config.following && shared?.main ? `Same as ${shared.main} · ` : ''}{billing(config.provider)}{suffix}</>}>
      {config.configured && several && <UseForAllButton busy={busy === 'all'} disabled={!!busy} count={shared.agents} onClick={() => void run('all', async () => {
        await applyToAll()
        toast({ title: `Applied to all ${shared.agents} agents`, text: 'Running agents are restarting. Stopped agents will use it when they start.' })
      }, () => undefined)}/>}
      {followLink}
    </ModelRow> : followLink}
    {onChatGPT && config.fast !== undefined && <FastModeRow on={config.fast} cost="Uses more of your plan." disabled={!!busy} onToggle={() => {
      const fast = !config.fast
      void run('fast', () => saveFast(fast), next => ({ title: 'Fast mode ' + (fast ? 'on' : 'off'), text: landing(next) }))
    }}/>}
    {config.configured && <EffortRow<Effort> agentName={name} uses="plan or key" value={effort} choices={offeredEfforts(!!config.maxEffort, effort)} disabled={!!busy}
      saving={busy.startsWith('effort:') ? busy.slice(7) as Effort : null} onChoose={next => {
        if (next !== effort) void run('effort:' + next, () => saveEffort(config.provider, next), saved => ({ title: 'Effort set to ' + effortLabel(next),
          text: agent.status === 'stopped' ? `${name} uses it from its next start.` : saved.state === 'starting' ? `${name} is restarting to pick it up.` : saved.pending ? `${name} picks it up once it finishes what it’s doing.` : `${name} uses it from the next message.` }))
      }}/>}

    {connect === 'chatgpt' || connect === 'supergrok'
      ? <PlanDialog id={connect} again={!!plans[connect]?.connected} other={connect === 'chatgpt' && !!plans.chatgpt?.connected && !expired}
        onClose={() => { setConnect(undefined); reloadPlans() }} onConnected={() => connected(connect)}/>
      : connect && <KeyDialog provider={connect} onClose={() => setConnect(undefined)} onConnected={next => {
        setConnect(undefined)
        void run(connect.id, async () => next, () => ({ title: keyName(connect.id) + ' connected', text: landing(next) }))
      }}/>}
  </section>

  function follow() {
    void run('follow', async () => { setShared(await followMain()) }, () => ({ title: 'Using main agent settings', text: `Restarting ${name}. Future changes to ${shared?.main} will apply here too.` }))
  }
}

const order = ['anthropic', 'xai', 'openrouter', 'openai']
/** The usual companies first, then an endpoint of the owner's own. */
const place = (p: Provider) => (order.indexOf(p.id) + 9) % 9
const keyRow = (p: Provider) => ({ id: p.id, label: keyName(p.id), icon: <ModelMark provider={p.id} size={14}/> })

/** Where the model can't be chosen here, what runs instead. */
function Fixed({ config }: { config: SetupConfig }) {
  const local = config.provider === 'ollama'
  const [title, text] = local ? ['On this computer', 'Your agents think on this computer. Nothing you write goes to an AI company.']
    : config.configured ? ['Your own agent server', 'Azaris is connected to an agent you run yourself. Change its model there.']
    : ['Demo', 'The demo’s replies are written in advance, so there is no AI to choose. Start Azaris live to connect one.']
  return <section aria-label="AI model"><PlanRow mark={<ModelMark provider={local ? 'ollama' : 'custom'} badge/>} title={title} state={<SourceState connected={config.configured}/>}>
    {text}{config.model && <> It uses <span className="text-foreground">{config.model}</span>.</>}</PlanRow></section>
}

/** How much is left shows after a second sign-in, or at ChatGPT. */
function ChatGPTCard({ plan, busy, onConnect, onDisconnect }: { plan?: Plan; busy: boolean; onConnect: () => void; onDisconnect: () => void }) {
  const expired = !!plan?.expired
  const { accounts, loading, refresh } = useAccounts(!!plan?.connected, 'chatgpt')
  const [asking, setAsking] = useState(false)
  useEffect(() => { void refresh() }, [plan?.connected, plan?.account, refresh])
  const mine = accounts?.find(a => a.provider === 'chatgpt'), usage = mine?.usage
  return <><ChatGPTPlanCard mark={<ModelMark provider="chatgpt" badge/>} connected={!!plan?.connected} expired={expired} account={plan?.account} plan={mine?.plan} attention={expired} busy={busy} unavailable={plan?.available === false}
    usage={expired ? <ExpiredSignIn account={plan.account}>GPT models pause until you reconnect.</ExpiredSignIn>
      : usage?.windows.length ? <>
        <div className="space-y-2">{usage.windows.map(w => <UsageMeter key={limitName(w)} name={limitName(w)} used={w.used} note={resetIn(w.reset)} dim={usage.stale}/>)}</div>
        <UsageAge live={!usage.stale} age={readingAge(usage.checked)} refreshing={loading} onRefresh={() => void refresh(true)}>GPT models run here</UsageAge>
      </> : <p className="text-[12.5px] text-muted-foreground">GPT models run on your plan.{mine?.unknown && ' ChatGPT shows how much of it is left.'}</p>}
    offered={<p className="text-[12.5px] leading-5 text-muted-foreground">Pay for ChatGPT? Connect it: GPT models then run on your plan, with no bill from Azaris.</p>}
    actions={expired ? <button type="button" className={SETTINGS_BUTTON_SM} disabled={busy} onClick={onConnect}>Reconnect ChatGPT</button>
      : <>
        {mine?.offer && <button type="button" className={SETTINGS_BUTTON_SM} disabled={busy} onClick={() => setAsking(true)}>Show what’s left</button>}
        <a href={chatgptUsage} target="_blank" rel="noopener noreferrer" className={SETTINGS_BUTTON_SM}>Manage usage</a>
      </>}
    onConnect={onConnect} onDisconnect={onDisconnect}/>
    {asking && <LimitsDialog onClose={() => setAsking(false)} onConnected={() => { setAsking(false); void refresh() }}/>}
  </>
}
