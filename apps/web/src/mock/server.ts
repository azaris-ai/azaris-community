import type { Account } from '../app/account'
import type { Count } from '../app/count'
import { catalog, mockApps, sampleApps, type AppsMock } from './apps'
import type { VoiceInfo } from '../app/voice/voice'
import type { Agent, ChatFile, ChatSummary, LiveEvent, Message, Mode, Queued, SearchHit, Step, TurnEvent } from '../api/types'
import { createChannelsMock } from './channels'
import { mockDocuments } from './library'
import { mockProfile } from './profile'
import type { AgentUsage } from '@/lib/usage-plans'
import { runtimeMock, type AgentRuntime } from './runtime'
import { mockSettings, type MockSettings } from './settings'

// A stand-in for the Azaris server, kept in memory. Tests use it as `fetch`,
// and `npm run dev:mock` serves it, so a page can be built without Docker.

type Chat = Omit<ChatSummary, 'running' | 'needsYou'> & { messages: Message[]; queue: Queued[]; draft: string }
type Turn = { events: TurnEvent[]; step?: Step; listeners: Set<(event: TurnEvent) => void>; answer?: (answer?: string) => void; stop: () => void }
/** `say`: text the agent writes before that step. */
type Reply = { text: string; steps?: (Partial<Step> & { say?: string })[]; ask?: Partial<Step> } & Pick<Message, 'files' | 'suggestions' | 'error' | 'model'>

export type MockOptions = {
  /** The optional Azaris account. Signing in is done at once here. */
  account?: Partial<Account>
  /** The anonymous daily count, seen and on unless this says otherwise. */
  count?: Partial<Count>
  /** Docker has no memory left for another agent. */
  crowded?: boolean
  mode?: Mode
  agents?: Agent[]
  chats?: Record<string, Partial<Chat>[]>
  configured?: boolean
  /** What was learned from the chats sits beside the notes, as in Local mode. */
  learns?: boolean | 'together'
  connected?: boolean
  /** Why commands and files are off, while they are. */
  computer?: () => string
  preferences?: object
  /** What /api/models, /api/skills and /api/toolsets say. */
  models?: object
  skills?: object[]
  toolsets?: object[]
  settings?: MockSettings
  apps?: AppsMock
  reply?: (message: string) => Reply
  /** Routines, updates, reviews, sessions and logs, for each agent. */
  runtime?: Record<string, AgentRuntime>
  /** What the agents used of the plans, and who can't be counted. */
  used?: Partial<AgentUsage>
  /** Voice isn't there unless it is given. `hears` are the things said, in turn. */
  voice?: Partial<VoiceInfo> & { hears?: string[]; tidied?: string }
  /** Between two words of a reply. 0 writes it at once. */
  pace?: number
}

const minute = 60_000
const sampleVoices: Pick<VoiceInfo, 'voices' | 'languages' | 'own' | 'usual' | 'agents'> = {
  voices: [{ id: 'heart', name: 'Heart', language: 'en' }, { id: 'michael', name: 'Michael', language: 'en' }, { id: 'emma', name: 'Emma (British)', language: 'en' }, { id: 'siwis', name: 'Siwis', language: 'fr' }],
  languages: [{ code: 'en', name: 'English', label: 'English' }, { code: 'fr', name: 'French', label: 'Français' }, { code: 'de', name: 'German', label: 'Deutsch' }],
  own: [], usual: { language: 'en', voice: '', replies: 'quick', progress: 'brief', thinking: 'auto', words: [] }, agents: {},
}
export const uuid = (n: number) => n.toString(16).padStart(8, '0') + '-0000-4000-8000-000000000000'
const json = (body: unknown, status = 200) => Response.json(body, { status })
const refuse = (error: string, status = 400) => json({ error }, status)

function eventStream<T>(start: (send: (event: T) => void, close: () => void) => () => void, signal?: AbortSignal | null) {
  let end = () => {}
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const encoder = new TextEncoder()
      let open = true
      const stop = start(event => { if (open) controller.enqueue(encoder.encode('data: ' + JSON.stringify(event) + '\n\n')) }, () => {
        if (open) { open = false; controller.close() }
      })
      end = () => { open = false; stop() }
      signal?.addEventListener('abort', () => {
        if (open) { end(); try { controller.error(new DOMException('Aborted', 'AbortError')) } catch { /* Closed already. */ } }
      })
    },
    cancel: () => end(),
  })
  return new Response(body, { headers: { 'Content-Type': 'text/event-stream' } })
}

export function createMock(options: MockOptions = {}) {
  const { mode = 'managed', crowded, configured = true, connected = true, pace = 0 } = options
  const reply = options.reply ?? ((message): Reply => ({ text: `You said: ${message}` }))
  let agents: Agent[] = options.agents ?? [{ id: 'default', name: 'Atlas', color: '#3868ee', ...(!configured && { new: true }) }]
  let preferences = options.preferences ?? {}, revision = 0
  let account: Account = { available: true, ...options.account }
  let count = { available: true, on: true, shown: true, never: false, ...options.count }
  let owner: { name: string; timeZone: string; zoneChosen?: boolean } = { name: '', timeZone: '', ...options.settings?.owner }
  const chats = new Map<string, Map<string, Chat>>()
  const turns = new Map<string, Turn>()
  const listeners = new Set<(event: LiveEvent) => void>()
  const files = new Map<string, File>()
  let voice: VoiceInfo = { available: !!options.voice, state: 'ready', done: 0, total: 1_045e6, ...sampleVoices, ...options.voice }
  const calls: { path: string; method: string; agent: string; body?: any }[] = []
  let made = 1000
  const channels = createChannelsMock(mode === 'managed')
  const apps = mockApps(options.apps ?? {}, () => agents)

  const of = (agent: string) => {
    if (!chats.has(agent)) chats.set(agent, new Map())
    return chats.get(agent)!
  }
  const blank = (id: string): Chat => ({
    id, title: '', preview: '', updatedAt: Date.now(), pinned: false, archived: false, unread: false, source: 'web', messages: [], queue: [], draft: '',
  })
  for (const [agent, list] of Object.entries(options.chats ?? {})) for (const chat of list) {
    const full = { ...blank(chat.id ?? uuid(made++)), ...chat }
    const last = full.messages.at(-1)
    of(agent).set(full.id, { ...full, preview: chat.preview ?? last?.text ?? '' })
  }

  const summary = (agent: string, { messages, queue, draft, ...chat }: Chat): ChatSummary => {
    const turn = turns.get(agent + chat.id)
    return { ...chat, running: !!turn, needsYou: turn?.step?.status === 'pending' }
  }
  const emit = (event: LiveEvent) => listeners.forEach(send => send(event))
  const tellAgent = ({ id, ...look }: Agent) => emit({ type: 'agent', agent: id, emoji: '', letter: false, avatar: '', label: '', job: '', ...look } as LiveEvent)
  const settings = mockSettings({ configured, agents: () => agents, options: options.settings, change(id, next) {
    agents = agents.map(a => a.id === id ? { ...a, ...next } : a)
    tellAgent(agents.find(a => a.id === id)!)
    return agents.find(a => a.id === id)!
  } })
  const documents = mockDocuments(emit)
  const profile = mockProfile(emit, () => agents, { mode, learns: options.learns })
  const runtime = runtimeMock({ mode, data: options.runtime ?? {}, emit, made: () => uuid(made++), stream: eventStream })
  const changed = (agent: string, chat: Chat) => emit({ type: 'chat', agent, ...summary(agent, chat) })

  function add(agent: string, chat: Chat, message: Message) {
    chat.messages.push(message)
    if (message.text) chat.preview = message.text
    chat.updatedAt = message.at
  }

  async function run(agent: string, chat: Chat, { id: turnId, text, files }: Queued, greeting?: string) {
    const key = agent + chat.id
    if (greeting === undefined) {
      add(agent, chat, { id: turnId, role: 'user', at: Date.now(), text, ...(files?.length && { files }) })
      chat.title ||= text.replace(/\s+/g, ' ').slice(0, 80)
    }
    chat.archived = false
    let stopped = false
    const turn: Turn = { events: [], listeners: new Set(), stop: () => { stopped = true; turn.answer?.() } }
    const message: Message = { id: uuid(made++), role: 'assistant', at: Date.now(), text: '', steps: [] }
    const tell = (event: TurnEvent) => { turn.events.push(event); turn.listeners.forEach(send => send(event)) }
    const wait = () => new Promise(resolve => setTimeout(resolve, pace))
    turns.set(key, turn)
    changed(agent, chat)
    tell({ type: 'start', turnId, id: message.id, at: message.at })
    const { text: answer, steps = [], ask, ...rest }: Reply = greeting === undefined ? reply(text) : { text: greeting }
    const show = (step: Step) => {
      message.steps = [...message.steps!.filter(s => s.id !== step.id), step]
      tell({ type: 'step', step })
    }
    const say = async (words: string) => {
      for (const word of words.split(/(?<=\s)/)) {
        if (stopped) break
        message.text += word
        tell({ type: 'delta', text: word })
        if (pace) await wait()
      }
    }
    for (const { say: before, ...part } of steps) {
      if (before) await say(before)
      const step: Step = { id: uuid(made++), kind: 'tool', label: 'Worked', status: 'running', at: Date.now(), pos: message.text.length, ...part }
      show(step)
      await wait()
      show({ ...step, status: part.status ?? 'done' })
    }
    if (ask && !stopped) {
      const step: Step = { id: uuid(made++), kind: 'approval', label: 'Run a command', choices: ['once', 'deny'], at: Date.now(), pos: 0, ...ask, status: 'pending' }
      turn.step = step
      show(step)
      changed(agent, chat)
      const said = await new Promise<string | undefined>(resolve => { turn.answer = resolve })
      turn.step = undefined
      show({ ...step, status: said === undefined ? 'failed' : 'answered', ...(said !== undefined && (step.kind !== 'secret' || said) && { answer: step.kind === 'secret' ? 'Saved' : said }) })
      changed(agent, chat)
    }
    await say(answer)
    message.at = Date.now()
    if (stopped) message.stopped = true
    else Object.assign(message, rest)
    turns.delete(key)
    if (!of(agent).has(chat.id)) return turn.listeners.forEach(send => send({ type: 'done' }))
    add(agent, chat, message)
    if (!stopped) chat.unread = true
    // Its first reply settles a goal here.
    if (chat.goal?.id === turnId && !stopped) chat.goal = { ...chat.goal, state: 'done' }
    const next = chat.queue.shift()
    if (next) void run(agent, chat, next)
    else changed(agent, chat)
    tell({ type: 'message', message })
    tell({ type: 'done', next: !!next })
  }

  function search(q: string, first: string, all: boolean) {
    const hits: SearchHit[] = []
    for (const agent of [...agents].sort((a, b) => Number(b.id === first) - Number(a.id === first))) {
      if (!all && agent.id !== first) continue
      for (const chat of of(agent.id).values()) {
        const found = [...chat.messages].reverse().find(m => m.text.toLowerCase().includes(q))
        if (found || chat.title.toLowerCase().includes(q)) hits.push({ agent: agent.id, chat: chat.id, title: chat.title, snippet: found?.text ?? '', at: found?.at ?? chat.updatedAt, ...(found && { message: found.id }) })
      }
    }
    return hits
  }

  async function answer(url: URL, init: RequestInit): Promise<Response> {
    const headers = new Headers(init.headers)
    const agent = headers.get('X-Azaris-Agent') ?? url.searchParams.get('agent') ?? 'default'
    const post = init.method === 'POST'
    const body = post && typeof init.body === 'string' ? JSON.parse(init.body) : undefined
    calls.push({ path: url.pathname, method: init.method ?? 'GET', agent, body })
    const workspace = headers.get('X-Azaris-Workspace')
    if (workspace && workspace !== mode) return refuse('Workspace mode changed. Reload the page.', 409)
    const list = of(agent)
    const query = (name: string) => url.searchParams.get(name) ?? ''

    switch (url.pathname) {
      case '/api/usage/agents': return json({ days: 7, agents: agents.length, plans: [], missing: [], ...options.used })
      case '/api/agents': {
        if (!post) return json({ mode, agents: agents.map(a => ({ ...a, ...runtime.counts(a.id) })), crowded })
        const at = agents.findIndex(a => a.id === body.id)
        if (body.action === 'create') {
          const { action, ...look } = body
          const made_: Agent = { ...look, id: uuid(made++), ...(mode === 'managed' && { new: true }) }
          agents = [...agents, made_]
          tellAgent(made_)
          return json(made_, 201)
        }
        if (at < 0) return refuse('Unknown agent. Reload the page.', 404)
        if (body.action === 'update') {
          const { action, ...look } = body
          agents = agents.map(a => a.id === body.id ? { ...a, ...look } : a)
          tellAgent(agents[at])
          return json(agents[at])
        }
        if (body.action === 'delete') {
          agents = agents.filter(a => a.id !== body.id)
          emit({ type: 'agent', agent: body.id, deleted: true })
        }
        return json({ ok: true })
      }
      case '/api/status': return json({ mode: mode === 'replay' ? 'replay' : 'live', managed: mode === 'managed', configured: settings.configured(agent), connected, ...(options.computer?.() && { computer: options.computer() }) })
      case '/api/apps/catalog': return json(catalog)
      case '/api/apps': {
        const { status, body: said } = apps.answer(body)
        if (post && status === 200) emit({ type: 'apps' })
        return json(said, status)
      }
      case '/api/agent/apps': {
        const list = apps.ofAgent(agent, post ? body : undefined)
        if (post) emit({ type: 'apps' })
        return json(list)
      }
      case '/api/preferences': {
        if (post) {
          const { revision: made, ...next } = body
          if (made !== revision) return json({ error: 'Another window changed this first.', code: 'changed', preferences: { ...preferences, revision } }, 409)
          preferences = next
          revision++
          emit({ type: 'preferences', agent: '', revision })
        }
        return json({ ...preferences, revision })
      }
      case '/api/voice': {
        if (post && body.action === 'choose') voice = { ...voice, agents: { ...voice.agents, [body.agent]: { ...body.prefs, words: body.prefs.words.filter(Boolean) } } }
        if (post && body.action === 'forget') voice = { ...voice, own: voice.own.filter(v => v.id !== body.own.id) }
        if (post && body.action === 'own') {
          const { key, ...own } = body.own
          if (key === 'wrong') return refuse('ElevenLabs didn’t accept this API key. Check that it is allowed to use Text to Speech.', 409)
          const saved = { ...own, id: own.id ?? 'own-' + made++ }
          voice = { ...voice, own: [...voice.own.filter(v => v.id !== saved.id), saved] }
        }
        if (post && body.action === 'remove') voice = { ...voice, state: 'off', done: 0 }
        if (post && body.action === 'install') voice = { ...voice, state: 'downloading' }
        else if (!post && voice.state === 'downloading') {
          const done = Math.min(voice.total, voice.done + voice.total / 4)
          voice = { ...voice, done, state: done === voice.total ? 'ready' : 'downloading' }
        }
        return json(voice)
      }
      case '/api/voice/hear': return json({ text: options.voice?.hears?.shift() ?? 'What is on my calendar tomorrow?' })
      case '/api/voice/tidy': return json({ text: options.voice?.tidied ?? body.text })
      case '/api/voice/speak': return new Response(silence(), { headers: { 'Content-Type': 'audio/wav' } })
      case '/api/account': {
        if (!post) return json(account)
        account = { available: true, ...(body.action === 'signin' && { email: 'owner@example.com' }) }
        return json(body.action === 'signin' ? { available: true, url: 'https://azaris.ai/desktop/signin?s=mock' } : account)
      }
      case '/api/count': {
        if (post) count = { ...count, ...('on' in body && { on: body.on }), shown: count.shown || !!body.shown }
        return json(count)
      }
      case '/api/owner': {
        if (post && !(body.captured && owner.zoneChosen && body.zoneChosen !== false)) {
          const { captured, ...change } = body
          owner = { ...owner, ...change, ...('timeZone' in change && { zoneChosen: !captured && !!change.timeZone }) }
        }
        return json(owner)
      }
      case '/api/chats/welcome': {
        const started = agents.some(a => a.id === agent && a.new) && ![...list.values()].some(c => c.preview)
        agents = agents.map(({ new: _, ...a }) => a.id === agent ? a : { ...a, ...(_ && { new: _ }) })
        if (started) {
          const chat = list.get(body.id) ?? blank(body.id)
          list.set(chat.id, chat)
          const { name } = agents.find(a => a.id === agent)!
          void run(agent, chat, { id: uuid(made++), text: '' }, `Hey, I’m ${name}. What would you like me to work on?`)
        }
        emit({ type: 'agent', agent })
        return json({ started })
      }
      case '/api/events': return eventStream<LiveEvent>(send => {
        send({ type: 'ready' })
        listeners.add(send)
        return () => { listeners.delete(send) }
      }, init.signal)
      case '/api/chats': {
        if (!post && !url.searchParams.has('id')) return json({ chats: [...list.values()].map(c => summary(agent, c)) })
        const id = post ? body.id : query('id')
        const chat = list.get(id) ?? (post && ('title' in body || 'draft' in body) ? blank(id) : undefined)
        if (!chat) return refuse('This chat no longer exists.', 404)
        if (!post) {
          const end = chat.messages.findIndex(m => m.id === query('before'))
          const upTo = chat.messages.slice(0, end < 0 ? undefined : end), page = upTo.slice(-50)
          return json({ chat: summary(agent, chat), messages: page, queue: chat.queue, draft: chat.draft, more: page.length < upTo.length })
        }
        const { id: _, read, ...change } = body
        const next = Object.assign(chat, change, read !== undefined && { unread: !read })
        list.set(id, next)
        changed(agent, next)
        return json({ chat: summary(agent, next) })
      }
      case '/api/chats/delete': {
        turns.get(agent + body.id)?.stop()
        if (list.delete(body.id)) emit({ type: 'chatDeleted', agent, id: body.id })
        return json({ deleted: true })
      }
      case '/api/chats/import': {
        let imported = 0
        for (const chat of body.chats) if (!list.has(chat.id)) {
          list.set(chat.id, { ...blank(chat.id), ...chat, preview: chat.messages.at(-1)?.text ?? '' })
          imported++
        }
        return json({ imported })
      }
      case '/api/chats/search': {
        const q = query('q').trim().toLowerCase()
        return q.length < 2 ? refuse('Search for 2 to 200 characters.') : json({ hits: search(q, agent, query('all') === '1') })
      }
      case '/api/toolsets': return json({ toolsets: options.toolsets ?? [] })
      // A list given to the mock stands in for the page's own.
      case options.skills && '/api/skills': return json({ skills: options.skills })
      case options.models && '/api/models': return json(options.models)
      case options.models && '/api/setup': {
        if (post) options.models = { ...options.models, provider: body.provider, model: body.model }
        const { provider, model } = options.models as { provider?: string; model?: string }
        return json({ provider, model, state: configured ? 'ready' : 'unconfigured' })
      }
      case '/api/file': {
        if (!post) {
          const file = files.get(query('id'))
          return file ? new Response(file, { headers: { 'Content-Type': file.type || 'application/octet-stream', 'Content-Length': String(file.size) } }) : (await documents(url, init, agent, body))!
        }
        const sent = (init.body instanceof FormData ? init.body : await new Response(init.body, { headers }).formData()).get('file') as File
        const id = uuid(made++)
        files.set(id, sent)
        return json({ file: { id, name: sent.name, type: sent.type, size: sent.size, by: 'you' } satisfies ChatFile }, 201)
      }
      case '/api/chat/goal': {
        const chat = list.get(body.sessionId)
        if (!chat?.goal) return refuse('No goal is running in this conversation.', 409)
        chat.goal = { ...chat.goal, state: 'paused' }
        turns.get(agent + chat.id)?.stop()
        changed(agent, chat)
        return json({ goal: chat.goal })
      }
      case '/api/chat': {
        if (body.resume) {
          const chat = list.get(body.sessionId)
          if (!chat) return refuse('This chat no longer exists.', 404)
          chat.messages = chat.messages.filter(m => m !== chat.messages.at(-1))
          const asked = chat.messages.pop()
          if (asked) void run(agent, chat, asked)
          return json({ turnId: asked?.id, queued: false })
        }
        if (!body.message?.trim() && !body.attachments?.length) return refuse('Write a message first.')
        const chat = list.get(body.sessionId) ?? blank(body.sessionId)
        list.set(chat.id, chat)
        if (body.model !== undefined) Object.assign(chat, { model: body.model, modelProvider: body.modelProvider })
        if (body.effort !== undefined) chat.effort = body.effort
        const attached = (body.attachments ?? []).map((id: string): ChatFile => ({ id, name: files.get(id)?.name ?? 'file', type: files.get(id)?.type, size: files.get(id)?.size, by: 'you' }))
        const item: Queued = { id: body.turnId, text: body.message, at: Date.now(), ...(attached.length && { files: attached }) }
        if (body.goal) chat.goal = { id: body.turnId, text: body.message, state: 'active', used: 0, max: body.goalTurns ?? 20 }
        const running = turns.get(agent + chat.id)
        if (running) {
          if (body.steer) chat.queue.unshift(item)
          else chat.queue.push(item)
          if (body.steer) running.stop()
          changed(agent, chat)
        } else void run(agent, chat, item)
        return json({ turnId: body.turnId, queued: !!running })
      }
      case '/api/chat/queue': {
        const chat = list.get(body.sessionId)
        if (!chat) return refuse('This chat no longer exists.', 404)
        const now = chat.queue.find(q => q.id === body.now)
        chat.queue = body.clear ? [] : [...(now ? [now] : []), ...chat.queue.filter(q => q.id !== body.remove && q !== now)]
        if (now) turns.get(agent + chat.id)?.stop()
        changed(agent, chat)
        return json({ queue: chat.queue })
      }
      case '/api/chat/stop': {
        const turn = turns.get(agent + body.sessionId), idle = of(agent).get(body.sessionId)
        turn?.stop()
        if (!turn && idle?.continuesAt) { delete idle.continuesAt; changed(agent, idle) }
        return json({ stopped: !!turn })
      }
      case '/api/chat/stream': {
        const turn = turns.get(agent + query('sessionId'))
        return eventStream<TurnEvent>((send, close) => {
          const follow = (event: TurnEvent) => { send(event); if (event.type === 'done' || event.type === 'error') close() }
          if (!turn) { send({ type: 'idle' }); close(); return () => {} }
          turn.events.forEach(follow)
          turn.listeners.add(follow)
          return () => { turn.listeners.delete(follow) }
        }, init.signal)
      }
      case '/api/respond': {
        const turn = [...turns.values()].find(t => t.step?.id === body.id)
        if (!turn?.answer) return refuse('Request is no longer available.', 409)
        turn.answer(body.decline ? '' : [body.answer].flat().join(', '))
        return json({ answered: true })
      }
      case '/api/agents/avatar':
        agents = agents.map(a => a.id === agent ? { ...a, avatar: String(made++), emoji: '', letter: false } : a)
        tellAgent(agents.find(a => a.id === agent)!)
        return json(agents.find(a => a.id === agent))
      default: {
        const found = settings.answer(url.pathname, agent, post ? body ?? {} : undefined, url.searchParams)
        if (found) return json(...found)
        return channels.answer(url, body) ?? runtime.answer({ url, agent, post, body, signal: init.signal }) ?? await documents(url, init, agent, body) ?? profile(url, agent, body) ?? refuse('Not in the mock server.', 404)
      }
    }
  }

  return {
    calls, emit, settings, channels, browsers: runtime.browsers, chats: (agent = 'default') => [...of(agent).values()], preferences: () => preferences, agents: () => agents,
    fetch: (input: string | URL, init: RequestInit = {}) => answer(new URL(input, 'http://localhost'), init),
  }
}

export type Mock = ReturnType<typeof createMock>

/** A second and a half of nothing, as a WAV file. */
function silence() {
  const rate = 8000, bytes = rate * 3, wav = new DataView(new ArrayBuffer(44 + bytes))
  const word = (at: number, text: string) => [...text].forEach((c, i) => wav.setUint8(at + i, c.charCodeAt(0)))
  word(0, 'RIFF'); wav.setUint32(4, 36 + bytes, true); word(8, 'WAVEfmt '); wav.setUint32(16, 16, true)
  wav.setUint16(20, 1, true); wav.setUint16(22, 1, true); wav.setUint32(24, rate, true); wav.setUint32(28, rate * 2, true)
  wav.setUint16(32, 2, true); wav.setUint16(34, 16, true); word(36, 'data'); wav.setUint32(40, bytes, true)
  return wav.buffer
}

const read = (detail: string): Partial<Step> => ({ label: 'Read a file', tool: 'read_file', detail })
const plan = (done: number): Partial<Step> => ({ id: 'plan', kind: 'plan', label: 'Tasks', status: done < 4 ? 'running' : 'done',
  plan: ['Pull the last six months of orders', 'Compare price and delivery times', 'Work out the cost of late deliveries', 'Write the recommendation']
    .map((text, i) => ({ text, status: i < done ? 'completed' : i === done ? 'in_progress' : 'pending' })) })

/** "show question" and the like get a reply of that kind, to look at one. */
const scripted: Record<string, Reply> = {
  approve: { text: 'Done.', ask: { label: 'Run a command', detail: 'rm -r build', plain: 'It will delete files. Deleted files can’t be brought back.' } },
  question: { text: 'Saturday it is.', ask: { kind: 'question', label: 'Which day suits you?', choices: ['Friday', 'Saturday'] } },
  choose: { text: 'Noted.', ask: { kind: 'question', label: 'What should I plant?', choices: ['Beans', 'Kale', 'Peas'], multi: true } },
  secret: { text: 'I can reach the greenhouse now.', ask: { kind: 'secret', label: 'Greenhouse API key', detail: 'To read the temperature.' } },
  page: { text: 'Here is the bed plan.\n\n```azaris-page Bed plan\n<h1>Beds</h1><p>Beans, kale and peas.</p>\n```\n\nTell me what to move.' },
  work: { text: 'I read the notes and checked the forecast.\n\nRain on **Friday**, so water on Saturday.', steps: [
    { kind: 'thinking', label: 'Thought', detail: '**Planning the week**\n\nThe rota needs the forecast first.' },
    { label: 'Searched the web', tool: 'web_search', detail: 'forecast April 12', pos: 0 }, { label: 'Ran a command', tool: 'terminal', detail: 'cat notes.md', pos: 42, status: 'failed' },
    { kind: 'helper', label: 'Read the seed catalog', detail: 'Peas are sold out.', ms: 41_000 },
  ] },
  plan: { text: 'Go with Harlow for spring. Every delivery came on time.', steps: [
    plan(0), { say: 'I’ll pull the last six months of orders first.\n\n', ...read('orders-0.csv'), status: 'failed' },
    ...Array.from({ length: 11 }, (_, i) => read(`orders-${i + 1}.csv`)),
    plan(1), { say: 'Now I’m checking how each supplier does on delivery times.\n\n', label: 'Searched the web', tool: 'web_search', detail: 'Harlow Textiles delivery times' },
    { kind: 'thinking', label: 'Thought', detail: '**Comparing the two**\n\nNorthfield is cheaper, but its reviews mention late orders.' },
    { label: 'Searched the web', tool: 'web_search', detail: 'Northfield wholesale reviews' },
    plan(2), { say: 'Two of Northfield’s five deliveries came late. I’m working out what that cost you.\n\n', ...read('invoices.csv') },
    { label: 'Ran a command', tool: 'terminal', detail: 'python late_costs.py' }, plan(3), plan(4),
  ] },
  error: { text: '', error: { code: 'subscription_limit', message: 'Your ChatGPT plan has hit its usage limit.', fix: 'OpenAI shows when it resets. To keep going now, choose another AI model in Settings.', action: { label: 'Manage usage', href: 'https://chatgpt.com/settings/usage' } } },
}

/** An agent team with something going on in it, for looking at pages. */
export function sampleData(now = Date.now()): Pick<MockOptions, 'agents' | 'chats' | 'reply' | 'apps'> {
  let id = 1
  const said = (minutes: number, ...turns: [string, string][]): Message[] => turns.flatMap(([q, a], i): Message[] => {
    const at = now - (minutes + (turns.length - 1 - i) * 3) * minute
    return [{ id: uuid(id++), role: 'user', at: at - minute, text: q }, { id: uuid(id++), role: 'assistant', at, text: a }]
  })
  const chat = (title: string, minutes: number, turns: [string, string][], extra: Partial<Chat> = {}): Partial<Chat> =>
    ({ id: uuid(0xc0000000 + id++), title, updatedAt: now - minutes * minute, messages: said(minutes, ...turns), ...extra })
  return {
    apps: sampleApps,
    agents: [
      { id: 'default', name: 'Atlas', color: '#3868ee', job: 'Runs the community garden: meeting notes, the volunteer rota and the plant sale.' },
      { id: 'fern', name: 'Fern', color: '#22c55e', label: 'Garden' },
    ],
    chats: {
      default: [
        chat('Summarize the planning sync notes', 4, [
          ['Summarize the planning sync notes', '**Three decisions**\n\n- The plant sale moves to Saturday, April 12.\n- The seed budget is $1,200.\n- Marcus drafts the watering rota.'],
          ['Who owns item two?', '**Marcus Bell** owns item two — building the volunteer watering rota for April.'],
        ]),
        chat('Draft the volunteer email', 190, [['Draft the volunteer email', 'Subject: April watering rota\n\nHi everyone,\n\nWe need two volunteers for each Saturday in April.']]),
      ],
      fern: [chat('Water the seedlings', 55, [['When should I water the seedlings?', 'Early morning, every second day.']])],
    },
    reply: message => scripted[/^show (\w+)$/i.exec(message)?.[1].toLowerCase() ?? ''] ?? { text: `Here is what I found about “${message}”.\n\n- It is a sample reply.\n- The mock server wrote it.`, steps: [{ label: 'Searched the web', tool: 'web_search' }], suggestions: ['Tell me more', 'Save that as a note'] },
  }
}
