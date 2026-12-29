import { useCallback, useEffect, useState } from 'react'
import { agentFetch, get, post } from '../../api/client'
import { onLive } from '../../app/store'

// An agent's connection to an AI: what it runs on, what it could run on, and
// the sign-ins and keys behind that.

export type Provider = {
  id: string
  name: string
  model: string
  saved?: boolean
  savedModel?: string
  baseUrl?: string
  kind?: 'subscription' | 'api-key'
}

export type SetupConfig = {
  managed: boolean
  configured: boolean
  provider: string
  model: string
  providers: Provider[]
  state?: 'unconfigured' | 'starting' | 'ready' | 'error'
  /** Saved, and used once the agent is idle. */
  pending?: boolean
  /** It uses the main agent's connection. */
  following?: boolean
  /** How hard the agent thinks. Unset is Medium. */
  effort?: string
  maxEffort?: boolean
  /** Only for a ChatGPT plan, the one that has it. */
  fast?: boolean
  error?: string
}

export type PlanId = 'chatgpt' | 'supergrok'
/** The second sign-in to ChatGPT, which only reads how much of the plan is left. */
export type SignInId = PlanId | 'chatgpt-limits'
export type Plan = {
  available: boolean
  connected: boolean
  state: 'idle' | 'pending' | 'connected' | 'error'
  url?: string
  code?: string
  message?: string
  account?: string
  expired?: boolean
  /** The account of the last sign-in to ChatGPT, also once it is signed out. */
  known?: string
}

/** Whose connection an agent could use, and how many agents there are. */
export type Shared = { main?: string; following: boolean; canFollow: boolean; mainProvider?: string; agents: number
  /** On the main agent: the names of those that use its connection. */
  followers?: string[] }

const names: Record<string, { key?: string; short: string; billing: string }> = {
  chatgpt: { short: 'ChatGPT', billing: 'Your ChatGPT plan' },
  supergrok: { short: 'SuperGrok', billing: 'Your SuperGrok plan' },
  'claude-plan': { short: 'Claude', billing: 'Your Claude plan' },
  anthropic: { key: 'Claude key', short: 'Claude key', billing: 'Your Claude key' },
  openai: { key: 'OpenAI key', short: 'OpenAI key', billing: 'Your OpenAI key' },
  openrouter: { key: 'OpenRouter key', short: 'OpenRouter', billing: 'Your OpenRouter key' },
  xai: { key: 'xAI key', short: 'xAI key', billing: 'Your xAI key' },
  custom: { key: 'Custom endpoint key', short: 'Custom', billing: 'Your custom endpoint' },
  ollama: { short: 'On this device', billing: 'Runs on this device' },
}
export const shortName = (id: string) => names[id]?.short ?? id
export const billing = (id: string) => names[id]?.billing ?? 'Your own key'
export const keyName = (id: string) => names[id]?.key ?? id + ' key'

export const isPlan = (config: SetupConfig, id: string) => config.providers.find(p => p.id === id)?.kind === 'subscription'
export const keyProviders = (config: SetupConfig) => config.providers.filter(p => p.kind !== 'subscription' && p.id !== 'ollama')

export const saveSetup = (body: { provider: string; model?: string; apiKey?: string }) => post<SetupConfig>('/api/setup', { model: '', apiKey: '', ...body })
export const forgetKey = (provider: string) => post<SetupConfig>('/api/setup', { action: 'disconnect', provider })
export const saveEffort = (provider: string, effort: string) => post<SetupConfig>('/api/setup', { action: 'effort', provider, effort })
export const saveFast = (fast: boolean) => post<SetupConfig>('/api/setup', { action: 'fast', provider: 'chatgpt', fast })

/** Save a key, unless its provider says it is wrong. Any other trouble, such
 * as no network, is no reason to turn it down. */
export async function connectKey(provider: Provider, apiKey: string, model = provider.savedModel || provider.model) {
  const check = await post<{ status: string; message: string }>('/api/setup/check', { provider: provider.id, model, apiKey }).catch(() => undefined)
  if (check?.status === 'invalid_key') throw Error(check.message)
  return saveSetup({ provider: provider.id, model, apiKey })
}

export const planPath = (id: SignInId) => '/api/subscriptions/' + id
export const readPlan = (id: SignInId, signal?: AbortSignal) => get<Plan>(planPath(id), { signal })
/** `again` signs in beside the sign-in that works now, which stays until the new one is done. `other` is for another ChatGPT account. */
export const startPlan = (id: SignInId, how: { again?: boolean; other?: boolean } = {}) => post<Plan>(planPath(id), { action: 'start', ...how })
/** Where the browser ended up after a sign-in to ChatGPT on another computer. */
export const finishPlan = (address: string) => post<Plan>(planPath('chatgpt'), { action: 'finish', address })
export const cancelPlan = (id: SignInId) => post<Plan>(planPath(id), { action: 'cancel' }, { keepalive: true })

/** Sign out of a plan, for every agent. The answer says what this one goes on
 * with, and what is still to do at the provider. */
export async function disconnectPlan(id: string) {
  const { message } = await post<Plan>('/api/subscriptions/' + id, { action: 'disconnect' })
  return { config: await get<SetupConfig>('/api/setup'), message }
}

/** Spend one of the resets saved on the ChatGPT account. */
export const spendReset = () => post<Plan>(planPath('chatgpt-limits'), { action: 'reset' })

/** Where ChatGPT shows its owner what is left of the plan. */
export const chatgptUsage = 'https://chatgpt.com/settings/usage'

export const readShared = (signal?: AbortSignal) => get<Shared>('/api/setup/shared', { signal })
export const followMain = () => post<Shared>('/api/setup/shared', { action: 'follow' })
export const applyToAll = () => post<{ applied: number }>('/api/setup/shared', { action: 'apply' })

/** The agent's connection, read again when the agent changes, when the page
 * is looked at again, and while the agent starts. */
export function useSetup(agent: string) {
  const [config, setConfig] = useState<SetupConfig>()
  const [failed, setFailed] = useState(false)
  const read = useCallback(async () => {
    try {
      const response = await agentFetch('/api/setup', { agent, cache: 'no-store', signal: AbortSignal.timeout(12_000) })
      if (!response.ok) throw Error()
      setConfig(await response.json())
      setFailed(false)
    } catch { setFailed(true) }
  }, [agent])
  useEffect(() => {
    void read()
    const seen = () => { if (!document.hidden) void read() }
    const stop = onLive(event => { if (event.type === 'agent' && event.agent === agent && !event.deleted) void read() })
    window.addEventListener('focus', seen)
    return () => {
      stop()
      window.removeEventListener('focus', seen)
    }
  }, [read])
  const waiting = config?.state === 'starting' || config?.pending
  useEffect(() => {
    if (!waiting) return
    const timer = setTimeout(read, 2000)
    return () => clearTimeout(timer)
  }, [config, waiting])
  return { config, failed: failed && !config, setConfig, read }
}
