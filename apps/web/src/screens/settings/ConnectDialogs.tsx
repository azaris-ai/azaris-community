import { useEffect, useRef, useState } from 'react'
import { ApiKeyDialog, ChatGPTDeviceSteps, ChatGPTSignIn, ConnectBox, GrokDeviceSteps, PlanInUse } from '@/app/app/settings/connect-steps'
import { ModelMark } from '../../ModelMark'
import { cancelPlan, chatgptUsage, connectKey, finishPlan, readPlan, startPlan, type Plan, type PlanId, type Provider, type SetupConfig, type SignInId } from './connection'

export const reason = (error: unknown) => error instanceof Error && error.message ? error.message : 'Try again in a moment.'

const seenKey = 'azaris.community.chatgptPlanSeen'
/** Device codes work on their ChatGPT account. */
const codexKey = 'azaris.community.codexSignedIn'
const seen = (key: string) => { try { return !!localStorage.getItem(key) } catch { return false } }
const remember = (key: string) => { try { localStorage.setItem(key, '1') } catch { /* It is said again next time. */ } }

/** One sign-in, from asking for it until it is approved. It is given up when the dialog closes before that. */
function useSignIn(id: SignInId, how: () => Parameters<typeof startPlan>[1], every: number, onDone: () => void) {
  const [plan, setPlan] = useState<Plan>()
  const [starting, setStarting] = useState(false)
  const [error, setError] = useState('')
  const asked = useRef(false), done = useRef(false)
  const latest = useRef(onDone)
  latest.current = onDone

  async function start() {
    asked.current = true
    setStarting(true)
    setError('')
    setPlan(undefined)
    try {
      const next = await startPlan(id, how())
      if (next.state === 'error') throw Error(next.message)
      setPlan(next)
    } catch (e) { setError(reason(e)) }
    setStarting(false)
  }
  function take(next: Plan) {
    if (next.state === 'pending') return setPlan(next)
    if (next.state === 'connected') {
      if (done.current) return
      done.current = true
      return latest.current()
    }
    setPlan(next.state === 'error' ? next : undefined)
    setError(next.message || 'The sign-in ended before it was approved. Try again.')
  }
  useEffect(() => () => { if (asked.current && !done.current) void cancelPlan(id).catch(() => {}) }, [])
  useEffect(() => {
    if (!plan || done.current) return
    const timer = setTimeout(async () => {
      try { take(await readPlan(id, AbortSignal.timeout(10_000))) } catch { setPlan({ ...plan }) }
    }, plan.code || id === 'chatgpt' ? every : 1000)
    return () => clearTimeout(timer)
  }, [plan])
  const pending = plan?.state === 'pending'
  return { plan, error, start, take, waiting: starting || pending, link: pending ? plan.url ?? null : null,
    device: pending && plan.code ? { userCode: plan.code, verificationUrl: plan.url ?? '' } : null }
}

/** Sign in to ChatGPT with a button, or to Grok with a one-time code. It
 * closes itself once the sign-in is done. `again` replaces a sign-in that
 * keeps working meanwhile, `other` is for another ChatGPT account. */
export function PlanDialog({ id, again = false, other = false, onClose, onConnected }: {
  id: PlanId
  again?: boolean
  other?: boolean
  onClose: () => void
  onConnected: () => void
}) {
  const chatgpt = id === 'chatgpt'
  const [first, setFirst] = useState(false)
  const another = useRef(other)
  const { plan, error, start, take, waiting, link, device } = useSignIn(id, () => ({ ...(again && { again }), ...(another.current && { other: true }) }), chatgpt ? 1500 : 3000, () => {
    if (!chatgpt || seen(seenKey)) return onConnected()
    remember(seenKey)
    setFirst(true)
  })
  useEffect(() => { void start() }, [])

  if (first) return <div className="tw"><PlanInUse manageHref={chatgptUsage} onClose={onConnected}/></div>
  const retry = () => void start()
  return <div className="tw"><ConnectBox title={'Connect ' + (chatgpt ? 'ChatGPT' : 'Grok')} onClose={onClose} error={error}
    description={chatgpt ? 'Your agents then run on your ChatGPT plan, with no bill from Azaris. Your plan’s limits apply. You sign in at OpenAI.' : 'Sign in with the xAI account on your SuperGrok or X Premium+ plan. This agent then runs on Grok.'}>
    {chatgpt ? <ChatGPTSignIn link={link} starting={waiting} known={another.current ? undefined : plan?.known} mark={<ModelMark provider="chatgpt" size={18}/>} onRetry={retry}
      onOther={() => { another.current = true; void start() }}
      onAddress={async address => { try { take(await finishPlan(address)) } catch (e) { return reason(e) } return null }}/>
      : <GrokDeviceSteps device={device} starting={waiting} onRetry={retry}/>}
  </ConnectBox></div>
}

/** The switch at the bottom of ChatGPT's security settings, drawn, so people
 * know what to look for. */
const switchDrawing = <div role="img" aria-label="ChatGPT’s security settings, with “Enable device code authorization for Codex” switched on at the bottom"
  className="flex items-center justify-between gap-4 rounded-lg border border-border bg-background p-3">
  <div className="min-w-0 text-[12px] leading-5"><b className="block font-medium text-foreground">Enable device code authorization for Codex</b>
    <span className="text-muted-foreground">Use device code sign-in for headless or remote environments when the normal browser flow isn’t available.</span></div>
  <i className="relative h-5 w-9 shrink-0 rounded-full bg-primary after:absolute after:right-0.5 after:top-0.5 after:size-4 after:rounded-full after:bg-white"/></div>

/** The second sign-in to ChatGPT, for its limits. OpenAI's page turns a code
 * down until the switch in step 1 is on, so the code is asked for after that. */
export function LimitsDialog({ onClose, onConnected }: { onClose: () => void; onConnected: () => void }) {
  const [before] = useState(() => seen(codexKey))
  const [opened, setOpened] = useState(false)
  const [help, setHelp] = useState(false)
  const { error, start, waiting, device } = useSignIn('chatgpt-limits', () => ({}), 2000, () => { remember(codexKey); onConnected() })
  useEffect(() => { if (before) void start() }, [])
  return <div className="tw"><ConnectBox title="Show what’s left of your ChatGPT plan" onClose={onClose} error={error}
    description="OpenAI tells this only to Codex, its own app, so you sign in once more for Codex. Azaris uses that sign-in only to read your limits and use your saved resets.">
    <ChatGPTDeviceSteps connectedBefore={before} device={device} submitting={waiting} picture={switchDrawing} onRetry={() => void start()}
      securityOpened={opened} onSecurityClick={() => { if (!opened && !before) void start(); setOpened(true) }} toggleHelp={help} onToggleHelp={() => setHelp(!help)}/>
  </ConnectBox></div>
}

/** How each provider names its keys, and where to get one. */
export const keySites: Record<string, { title: string; site: string; href: string; prefix: string; billing: string }> = {
  anthropic: { title: 'Claude', site: 'console.anthropic.com', href: 'https://console.anthropic.com/settings/keys', prefix: 'sk-ant-…', billing: 'Billed per use by Anthropic, with no cap unless you set one.' },
  openai: { title: 'OpenAI', site: 'platform.openai.com', href: 'https://platform.openai.com/api-keys', prefix: 'sk-…', billing: 'Billed per use by OpenAI, with no cap unless you set one.' },
  xai: { title: 'xAI', site: 'console.x.ai', href: 'https://console.x.ai', prefix: 'xai-…', billing: 'Billed per use by xAI, with no cap unless you set one.' },
  openrouter: { title: 'OpenRouter', site: 'openrouter.ai', href: 'https://openrouter.ai/settings/keys', prefix: 'sk-or-…', billing: 'Spends the credits you add there. Set a key limit to cap it.' },
}

export const KeyHint = ({ provider }: { provider: Provider }) => {
  const site = keySites[provider.id]
  return site ? <>Get a key at <a href={site.href} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2">{site.site}</a>. {site.billing}</>
    : <>Goes to {provider.baseUrl}</>
}

export function KeyDialog({ provider, onClose, onConnected }: { provider: Provider; onClose: () => void; onConnected: (config: SetupConfig) => void }) {
  // Only an endpoint of the owner's own has no model to start with.
  const model = provider.savedModel || provider.model
  return <ApiKeyDialog title={keySites[provider.id]?.title ?? 'your endpoint'} note="The key is stored on this computer. This agent uses it, and so do agents that share its AI."
    placeholder={keySites[provider.id]?.prefix ?? 'Your API key'} hint={<KeyHint provider={provider}/>} asksModel={!model} onClose={onClose}
    onSubmit={async (key, asked) => {
      try { onConnected(await connectKey(provider, key, model || asked)) } catch (e) { return reason(e) }
      return null
    }}/>
}
