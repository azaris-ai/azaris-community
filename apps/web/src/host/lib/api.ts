import type { PickerModels } from '@/lib/model-picker'
import { queryKeys } from '@/lib/query-keys'
import type { AgentOutput, ChatSessionSummary } from '@/lib/types'
import { ApiError } from '../../api/client'
import type { ChatSummary } from '../../api/types'
import { queryClient } from '../../app/queryClient'
import { findChat, getState, readStatus, saveChat } from '../../app/store'
import { editPrefs, getPrefs } from '../../app/workspacePrefs'
import { readModels, switchModel } from '../../screens/conversation/models'
import type { Doc } from '../../screens/documents/library'
import { documentSource, documentsOptions } from '../../screens/documents/source'
import { toastError } from '../../ui/Toast'
import { integrations, telegram } from './channels-api'
import { chatSession, ownProvider, sharedProvider } from './chat-session'
import { logs, sessions, transcript } from './runtime'

// The few requests the shared code makes itself, answered by this app's own
// server and store.

export { ApiError }

export { ownProvider, sharedProvider }

const plans = ['chatgpt', 'supergrok', 'claude-plan']

const nothing: PickerModels = {
  provider: '', model: '', fast_mode: false, configured: false, inherited: false, account_filtered: false, models: [],
}

/** Agents that restart to run a model somebody picked. */
type Switch = { stop: AbortController; provider: string; model: string; since: string; running?: string }
const switches = new Map<string, Switch>()
export function forgetSwitchesForTests() {
  switches.forEach(s => s.stop.abort())
  switches.clear()
}

async function models(agent: string): Promise<PickerModels> {
  const status = getState().status[agent]
  if (status?.mode === 'replay' || !status?.managed) return nothing
  const data = await readModels(AbortSignal.timeout(20_000), agent), next = switches.get(agent)
  // One small model on this computer: there is nothing to pick from here, and
  // it can't think harder.
  if (data.provider === 'ollama') return { ...nothing, provider: data.provider, model: data.model }
  const own = data.models.filter(m => m.provider === data.provider).length
  return {
    ...nothing, configured: !!status.configured,
    provider: sharedProvider(next?.provider ?? data.provider), model: next?.model ?? data.model, reasoning_effort: data.effort,
    // A single row can be the stand-in for a list the plan did not give.
    account_filtered: plans.includes(data.provider) && own > 1,
    models: data.models.map(({ provider, contextK, maxEffort, input, output, vision, reasoning, ...m }) => ({
      ...m, provider: sharedProvider(provider), context_k: contextK, max_effort: maxEffort, input_per_m: input, output_per_m: output,
      vision: !!vision, reasoning: !!reasoning,
    })),
    ...(next && { applying: { since: next.since, running: next.running } }),
  }
}

const readAgain = (agent: string) => queryClient.invalidateQueries({ queryKey: queryKeys.providerModels(agent) })

/** Resolves once the model is saved. An agent that has to restart first goes
 * on doing that, and the list says so until it is done. */
function pick(agent: string, provider: string, model: string) {
  const list = queryClient.getQueryData<PickerModels>(queryKeys.providerModels(agent))
  const named = (p: string, id: string) => list?.models.find(m => m.id === id && m.provider === sharedProvider(p))?.name
  const saved = { provider: sharedProvider(provider), model, model_label: named(provider, model) ?? model }
  switches.get(agent)?.stop.abort()
  switches.delete(agent)
  const stop = new AbortController()
  let waits = false
  return new Promise<typeof saved>((resolve, reject) => {
    const over = () => {
      if (switches.get(agent)?.stop === stop) switches.delete(agent)
      void readStatus(agent)
      void readAgain(agent)
    }
    switchModel({ provider, id: model }, stop.signal, () => {
      waits = true
      switches.set(agent, { stop, provider, model, since: new Date().toISOString(), running: list && named(ownProvider(list.provider), list.model) })
      resolve(saved)
    }, agent).then(() => { resolve(saved); over() }, error => {
      if (!waits) reject(error)
      else if (!stop.signal.aborted) { toastError('Couldn’t switch model', error); over() }
    })
  })
}

export const sessionsOf = (agent: string) => (getState().chats[agent] ?? []).map(chatSession)

async function change(agent: string, id: string, { chat_model: model, chat_effort: effort }: { chat_model?: string; chat_effort?: string }) {
  const list = queryClient.getQueryData<PickerModels>(queryKeys.providerModels(agent))
  await saveChat(agent, id, {
    ...(model !== undefined && { model, modelProvider: model && ownProvider(list?.provider ?? '') }),
    ...(effort !== undefined && { effort: effort === 'default' ? '' : effort as ChatSummary['effort'] }),
  })
  const chat = findChat(agent, id)
  return chat && chatSession(chat)
}

const output = (agent: string, { id, name, size, final, createdAt }: Doc): AgentOutput => {
  const { url } = documentSource(agent)
  return {
    id, filename: name, size, content_type: '', channel: '', source_path: '', created_at: createdAt, final_at: final ? createdAt : null,
    url: url(id), link_url: url(id), download_url: url(id, true),
  }
}
async function outputs(agent: string, method: string, id: string, body: { final: boolean }) {
  if (method === 'DELETE') return documentSource(agent).remove(id)
  if (method === 'PATCH') return documentSource(agent).star(id, body.final)
  const { documents } = await queryClient.fetchQuery(documentsOptions(agent))
  return { outputs: documents.filter(d => d.kind === 'output').map(d => output(agent, d)) }
}

async function answer(path: string, method: string, body: any): Promise<unknown> {
  const [address, query] = path.split('?')
  const [, , root, agent, what, id, key] = address.split('/').map(decodeURIComponent)
  if (path === '/api/prefs/model-favorites') {
    if (method === 'PUT') editPrefs(prefs => ({ ...prefs, favorites: body.models }))
    return { models: getPrefs().favorites }
  }
  if (root === 'agents' && what === 'provider') return method === 'PUT' ? pick(agent, ownProvider(body.provider), body.model) : models(agent)
  if (root === 'agents' && what === 'sessions') return method === 'PATCH' ? change(agent, id, body) : { sessions: sessionsOf(agent) }
  if (root === 'agents' && what === 'outputs') return outputs(agent, method, id, body)
  if (root === 'agents' && what === 'integrations') return integrations(agent, id, key, method, body ?? {})
  if (root === 'agents' && what === 'telegram') return telegram(agent, id, key, method, body ?? {})
  if (root === 'agents' && what === 'runtime') {
    if (id === 'logs') return logs(agent, new URLSearchParams(query).get('file') ?? 'agent')
    if (id === 'sessions') return key ? transcript(agent, key) : sessions(agent)
  }
  // A file's address here is already one that shows it.
  if (/^(\/api\/file\?|blob:)/.test(path)) return { url: path }
  throw new ApiError('This isn’t part of Azaris Community.', 404)
}

export const api = <T,>(path: string, init: { method?: string; body?: string } = {}) =>
  answer(path, init.method ?? 'GET', init.body && JSON.parse(init.body)) as Promise<T>
