import { agentFetch } from '../../api/client'
import { useSyncExternalStore } from 'react'

export type Model = {
  id: string
  name: string
  vendor: string
  /** The connection it runs on, and what pays for it. */
  provider: string
  source: string
  cost?: string
  input?: number
  output?: number
  contextK?: number
  vision?: boolean
  reasoning?: boolean
  recommended?: boolean
  new?: boolean
  maxEffort?: boolean
}
export type ModelList = { provider: string; model: string; effort: string; models: Model[] }

export const vendors = [
  ['openai', 'OpenAI'], ['anthropic', 'Anthropic'], ['google', 'Google'], ['xai', 'xAI'], ['moonshot', 'Moonshot'],
  ['zai', 'Z.ai'], ['qwen', 'Qwen'], ['deepseek', 'DeepSeek'], ['minimax', 'MiniMax'], ['mistral', 'Mistral'], ['other', 'Other'],
] as const
export const vendorName = (id: string) => vendors.find(v => v[0] === id)?.[1] ?? 'Other'
const plans: Record<string, string> = { chatgpt: 'ChatGPT', supergrok: 'SuperGrok', 'claude-plan': 'Claude' }
export const modelKey = (m: Pick<Model, 'provider' | 'id'>) => m.provider + ':' + m.id

export function validModel(model: string) {
  return /^[a-zA-Z0-9._:/-]{1,128}$/.test(model) && !model.includes('..') &&
    !model.includes('//') && !model.startsWith('/') && !model.endsWith('/')
}

export async function readModels(signal: AbortSignal, agent?: string): Promise<ModelList> {
  const response = await agentFetch('/api/models', { cache: 'no-store', signal, agent })
  if (!response.ok) throw Error('Model list unavailable')
  const data = await response.json()
  if (typeof data.provider !== 'string' || typeof data.model !== 'string' || !Array.isArray(data.models)) throw Error('Unexpected model list')
  learn(data.models)
  return data
}

// A reply only says which model ID wrote it. The lists give those a name.
let names = new Map<string, string>()
const listeners = new Set<() => void>()
function learn(models: Model[]) {
  if (models.every(m => names.has(m.id))) return
  names = new Map([...names, ...models.map(m => [m.id, m.name] as const)])
  listeners.forEach(update => update())
}
const plainName = (id: string) => id.split('/').at(-1)!.split('-').map(w => /^(gpt|glm)$/i.test(w) ? w.toUpperCase() : w.charAt(0).toUpperCase() + w.slice(1)).join(' ')

export function useModelNames() {
  const known = useSyncExternalStore(update => { listeners.add(update); return () => { listeners.delete(update) } }, () => names, () => names)
  return (id: string) => known.get(id) ?? plainName(id)
}

export const agentModel = (data: ModelList | undefined) =>
  data?.models.find(m => m.id === data.model && m.provider === data.provider)

export type Filter = { query: string; vision: boolean; reasoning: boolean; recommended: boolean }

export function visibleModels(models: Model[], view: string, favorites: string[], filter: Filter) {
  const query = filter.query.trim().toLowerCase()
  return models.filter(m => {
    if ((filter.vision && !m.vision) || (filter.reasoning && !m.reasoning) || (filter.recommended && !m.recommended)) return false
    if (query) return `${m.name} ${m.id} ${vendorName(m.vendor)}`.toLowerCase().includes(query)
    return view === 'all' || (view === 'favorites' ? favorites.includes(m.id) : m.vendor === view)
  })
}

/** An ID no list knows can still be typed, on any connection billed by key. */
export function typedModels(models: Model[], query: string): Model[] {
  const id = query.trim()
  if (!validModel(id)) return []
  const keys = new Map(models.filter(m => !(m.provider in plans)).map(m => [m.provider, m.source]))
  return [...keys].map(([provider, source]) => ({ id, name: id, vendor: 'other', provider, source }))
}

const usd = (n: number) => '$' + (Number.isInteger(n) ? n : n.toFixed(2))

export function modelDetail(m: Model, tagged: boolean) {
  const parts: string[] = []
  if (m.input != null && m.output != null) parts.push(`${usd(m.input)} in · ${usd(m.output)} out per 1M tokens`)
  else if (!tagged && m.source) parts.push(m.source)
  if (m.contextK) parts.push((m.contextK >= 1000 ? Math.round(m.contextK / 100) / 10 + 'M' : m.contextK + 'K') + ' context')
  return parts.join(' · ')
}

/** Says that a plan's own list is what the rows come from. */
export function accountNote(rows: Model[], { provider }: Pick<ModelList, 'provider'>) {
  const plan = plans[provider], own = rows.filter(m => m.provider === provider).length
  // A single row can be the stand-in for a list the plan did not give.
  if (!plan || own < 2) return
  return own === rows.length ? `Showing the models your ${plan} plan can run.` : `The models on your ${plan} plan are the ones it can run.`
}

type Setup = { provider: string; model: string; state: 'unconfigured' | 'starting' | 'ready' | 'error'; pending?: boolean }

export class PickerError extends Error {}

async function setup(signal: AbortSignal, agent?: string, body?: string): Promise<Setup> {
  const response = await agentFetch('/api/setup', {
    cache: 'no-store', signal, agent,
    ...(body && { method: 'POST', headers: {'Content-Type': 'application/json'}, body }),
  })
  if (!response.ok) {
    if (response.status === 409) throw new PickerError('This switch is unavailable. Finish any active runs and check your connection in AI model settings.')
    throw new PickerError(body ? 'Couldn’t switch models. Check AI model settings.' : 'Couldn’t confirm the switch. Check AI model settings.')
  }
  return response.json()
}

/** Changes the agent's own model. `waiting` is called when the agent has to
 * restart first, which it does once it is done with what it is doing. Only
 * GET is retried: a missing response to POST may still mean it was saved. */
export async function switchModel(target: Pick<Model, 'provider' | 'id'>, signal: AbortSignal, waiting?: () => void, agent?: string) {
  if (!validModel(target.id)) throw new PickerError('Choose a valid model.')
  let next = await setup(AbortSignal.any([signal, AbortSignal.timeout(60_000)]), agent, JSON.stringify({ provider: target.provider, model: target.id, apiKey: '' }))
  for (let missed = 0, told = false; ;) {
    signal.throwIfAborted()
    if (next.provider !== target.provider || next.model !== target.id) {
      throw new PickerError('The active model changed. Check your selection before continuing.')
    }
    if (next.state === 'error') throw new PickerError('The model was saved but the agent could not start. Check AI model settings.')
    if (next.state === 'ready' && !next.pending) return
    if (!told) { told = true; waiting?.() }
    await new Promise(resolve => setTimeout(resolve, 1000))
    signal.throwIfAborted()
    try { next = await setup(AbortSignal.any([signal, AbortSignal.timeout(12_000)]), agent); missed = 0 }
    catch (error) { if (signal.aborted || ++missed > 10) throw error }
  }
}
