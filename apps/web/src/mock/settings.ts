import type { Agent } from '../api/types'
import type { Model } from '../screens/conversation/models'
import type { Plan, PlanId, SetupConfig, SignInId } from '../screens/settings/connection'
import type { PlanReading } from '@/lib/usage-plans'

// The mock server's agent settings: what an agent runs on, whether it is up,
// its disk and the owner's clock.

type MockPlan = Plan & { mark?: string; plan?: string }

export type MockSettings = {
  /** What an agent is connected to. Unset fields keep their defaults. */
  setup?: Record<string, Partial<SetupConfig>>
  plans?: Partial<Record<SignInId | 'claude-plan', Partial<MockPlan>>>
  /** What is left of the Claude plan. */
  usage?: Partial<PlanReading>
  /** And of the ChatGPT plan, once `chatgpt-limits` is signed in. */
  chatgptUsage?: Partial<PlanReading>
  storage?: object
  owner?: { name?: string; timeZone?: string; zoneChosen?: boolean }
}

const plan = (id: string, name: string, model: string) => ({ id, name, model, kind: 'subscription' as const })
const key = (id: string, name: string, model: string) => ({ id, name, model, kind: 'api-key' as const })
const providers = [
  plan('chatgpt', 'ChatGPT', 'gpt-6-astra'), plan('supergrok', 'SuperGrok', 'grok-4.7'), plan('claude-plan', 'Claude plan', 'claude-opus-5-6'),
  key('openai', 'OpenAI', 'gpt-6-astra'), key('anthropic', 'Anthropic', 'claude-opus-5-6'), key('openrouter', 'OpenRouter', 'anthropic/claude-opus-5.6'),
  key('xai', 'xAI', 'grok-4.7'),
]
const catalog: Model[] = [
  { id: 'gpt-6-astra', name: 'GPT-6 Astra', vendor: 'openai', provider: 'chatgpt', source: 'ChatGPT plan', contextK: 400, vision: true, reasoning: true, recommended: true, maxEffort: true },
  { id: 'gpt-6-luna', name: 'GPT-6 Luna', vendor: 'openai', provider: 'chatgpt', source: 'ChatGPT plan', contextK: 400, vision: true, reasoning: true },
  { id: 'claude-opus-5-6', name: 'Claude Opus 5.6', vendor: 'anthropic', provider: 'claude-plan', source: 'Claude plan', contextK: 1000, vision: true, reasoning: true, recommended: true },
  { id: 'claude-opus-5-6', name: 'Claude Opus 5.6', vendor: 'anthropic', provider: 'anthropic', source: 'Claude key', input: 5, output: 25, contextK: 1000, vision: true, reasoning: true, recommended: true },
  { id: 'grok-4.7', name: 'Grok 4.7', vendor: 'xai', provider: 'xai', source: 'xAI key', input: 3, output: 15, contextK: 256, reasoning: true },
]
const hour = 3_600_000

export function mockSettings({ configured, agents, change, options = {} }: {
  configured: boolean; agents: () => Agent[]; change: (id: string, next: Partial<Agent>) => Agent; options?: MockSettings
}) {
  const setups = new Map<string, SetupConfig>()
  const plans: Record<string, MockPlan> = {}
  for (const id of ['chatgpt', 'chatgpt-limits', 'supergrok', 'claude-plan']) {
    const on = id === 'chatgpt' && configured
    plans[id] = { available: true, connected: on, state: on ? 'connected' : 'idle', ...(on && { account: 'alex@example.com' }), ...options.plans?.[id as SignInId] }
  }
  const ahead = (hours: number) => new Date(Date.now() + hours * hour).toISOString()
  const limits: Record<string, PlanReading> = {
    'claude-plan': { windows: [{ label: 'Session', used: 0, reset: ahead(5), minutes: 300 }, { label: 'Weekly', used: 18, reset: ahead(144), minutes: 10080 }, { label: 'Weekly', model: 'Fable', used: 0, reset: ahead(144), minutes: 10080 }], banked: 0, checked: Date.now(), ...options.usage },
    chatgpt: { windows: [{ label: 'Session', used: 30, reset: ahead(3), minutes: 300 }, { label: 'Weekly', used: 41, reset: ahead(90), minutes: 10080 }], banked: 1, checked: Date.now(), ...options.chatgptUsage },
  }
  const known = (id: string) => id === 'claude-plan' || id === 'chatgpt' && plans['chatgpt-limits'].connected
  const limitsOf = (id: string) => ({ provider: id, account: plans[id].account, mark: plans[id].mark, plan: plans[id].plan ?? (id === 'chatgpt' && known(id) ? 'Plus' : undefined), expired: plans[id].expired, ...(!known(id) && { unknown: true }), ...(id === 'chatgpt' && { offer: !known(id), manage: 'https://chatgpt.com/settings/usage' }), ...(id === 'supergrok' && { manage: 'https://grok.com/dashboard' }), usage: known(id) && limits[id] || { windows: [], banked: 0, checked: 0 } })
  let storage = options.storage ?? { available: true, total: 60 * 2 ** 30, free: 41 * 2 ** 30, mine: 3 * 2 ** 30, caches: 620 * 2 ** 20,
    items: [{ path: 'workspace/videos/launch.mp4', size: 1.4 * 2 ** 30, dir: false }, { path: 'workspace/dataset', size: 730 * 2 ** 20, dir: true }] }

  function setup(agent: string): SetupConfig {
    if (!setups.has(agent)) setups.set(agent, {
      managed: true, configured, provider: configured ? 'chatgpt' : '', model: configured ? 'gpt-6-astra' : '', state: configured ? 'ready' : 'unconfigured', maxEffort: true,
      providers: providers.map(p => ({ ...p })), ...(configured && { fast: false }), ...options.setup?.[agent],
    })
    return setups.get(agent)!
  }
  const connect = (agent: string, provider: string, model?: string) => {
    const now = setup(agent)
    if (agent === 'default') for (const a of agents()) {
      const other = a.id !== agent && setup(a.id)
      if (other && other.following) Object.assign(other, { provider, model })
    }
    now.providers.forEach(p => { if (p.id === provider) p.saved = true })
    Object.assign(now, { configured: true, provider, model: model || now.providers.find(p => p.id === provider)?.model, state: 'ready', ...(agent !== 'default' && { following: false }), fast: provider === 'chatgpt' ? !!now.fast : undefined })
    return now
  }
  const leave = (agent: string, provider: string) => {
    const now = setup(agent)
    now.providers.forEach(p => { if (p.id === provider) p.saved = false })
    if (now.provider === provider) Object.assign(now, { configured: false, provider: '', model: '', state: 'unconfigured' })
    const plan = now.provider ? undefined : Object.keys(plans).find(id => id !== provider && plans[id].connected)
    if (plan) connect(agent, plan)
    return now
  }
  const shared = (agent: string) => {
    const main = agents().find(a => a.id === 'default')!, own = agent === 'default', from = setup('default')
    return { ...(!own && { main: main.name, mainProvider: from.provider }), following: !own && !!setup(agent).following, canFollow: !own && from.configured, agents: agents().length,
      ...(own && { followers: agents().filter(a => a.id !== agent && setup(a.id).following).map(a => a.name) }) }
  }
  const sign = (id: string, body: any): Plan => {
    if (body.action === 'start') plans[id] = { ...plans[id], state: 'pending', ...(id === 'chatgpt' ? { url: 'https://example.com/authorize', known: plans[id].account } : { url: 'https://example.com/device', code: 'ABCD-12345' }) }
    if (body.action === 'reset') limits.chatgpt = { ...limits.chatgpt, banked: limits.chatgpt.banked - 1, checked: Date.now(), windows: limits.chatgpt.windows.map(w => ({ ...w, used: 0 })) }
    if (body.action === 'cancel') plans[id] = { ...plans[id], state: plans[id].connected ? 'connected' : 'idle', url: undefined, code: undefined }
    if (body.action === 'finish') plans[id] = { available: true, connected: true, state: 'connected', account: 'alex@example.com' }
    if (body.action === 'disconnect') {
      agents().forEach(a => leave(a.id, id))
      plans[id] = { available: true, connected: false, state: 'idle' }
    }
    return plans[id]
  }

  return {
    configured: (agent: string) => setup(agent).configured,
    /** The person approved a pending sign-in. */
    approve(id: SignInId, plan: Partial<Plan> = {}) { plans[id] = { available: true, connected: true, state: 'connected', account: 'alex@example.com', ...plan } },
    answer(path: string, agent: string, body: any, query?: URLSearchParams): [unknown, number?] | undefined {
      const status = agents().find(a => a.id === agent)?.status ?? 'running'
      switch (path) {
        case '/api/setup': {
          if (!body) return [setup(agent)]
          if (body.action === 'disconnect') return [leave(agent, body.provider)]
          if (body.action) return [Object.assign(setup(agent), body.action === 'fast' ? { fast: body.fast } : { effort: body.effort })]
          return [connect(agent, body.provider, body.model)]
        }
        case '/api/setup/check': return [/bad/.test(body.apiKey) ? { status: 'invalid_key', message: 'This key was turned down. Copy it again and check that nothing is missing.' } : { status: 'ok', message: '' }]
        case '/api/setup/shared': {
          if (body?.action === 'follow') Object.assign(setup(agent), { configured: true, following: true, provider: setup('default').provider, model: setup('default').model, state: 'ready' })
          if (body?.action === 'apply') {
            const others = agents().filter(a => a.id !== agent)
            others.forEach(a => connect(a.id, setup(agent).provider, setup(agent).model))
            return [{ applied: others.length }]
          }
          return [shared(agent)]
        }
        case '/api/models': {
          const { provider, model, effort = '', providers } = setup(agent)
          return [{ provider, model, effort, models: catalog.filter(m => m.provider === provider || providers.some(p => p.id === m.provider && p.saved)) }]
        }
        case '/api/subscriptions/limits': {
          const id = query?.get('read')
          if (id) return [{ ...limitsOf(id), usage: { ...limitsOf(id).usage, checked: Date.now(), stale: false } }]
          return [{ plans: ['chatgpt', 'claude-plan', 'supergrok'].filter(id => plans[id].connected).map(limitsOf) }]
        }
        case '/api/agent/power':
          if (body && body.action !== 'stop' && !setup(agent).configured) return [{ error: 'Connect a model provider before starting this agent.' }, 409]
          if (body) change(agent, { status: body.action === 'stop' ? 'stopped' : 'running' })
          return [{ status: body ? body.action === 'stop' ? 'stopped' : 'running' : status, error: '', computer: 'running', computerError: '' }]
        case '/api/agent/storage': {
          const disk = storage as { items: { path: string; size: number }[]; caches: number; free: number }
          if (!body) return [{ agents: agents().length, ...disk }]
          const freed = body.action === 'clearCaches' ? disk.caches : disk.items.find(i => i.path === body.path)?.size ?? 0
          storage = { ...disk, free: disk.free + freed, ...(body.action === 'clearCaches' ? { caches: 0 } : { items: disk.items.filter(i => i.path !== body.path) }) }
          return [{ freed }]
        }
        case '/api/agent/import': return [{ persona: true, memories: 2, skills: 3, files: 1, skipped: [], connections: ['github', 'telegram'], profiles: [] }]
      }
      const id = path.match(/^\/api\/subscriptions\/([a-z-]+)$/)?.[1]
      if (id && plans[id]) return [body ? sign(id, body) : plans[id]]
    },
  }
}
