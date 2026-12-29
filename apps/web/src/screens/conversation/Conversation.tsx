import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { QueryClientProvider, useQuery } from '@tanstack/react-query'
import { RefreshCw } from 'lucide-react'
import { ArchivedChatBanner } from '@/app/_components/agent-banners'
import { parseDecisions } from '@/app/_components/agent-decisions'
import { ChatContent, type ComposerHandle } from '@/app/_components/chat-content'
import { GoalChip } from '@/app/_components/goal-chip'
import { ownProvider, sessionsOf } from '@/lib/api'
import { takeFiles } from '@/lib/agent-files'
import { pendingChatEffort, setPendingChatEffort } from '@/lib/chat-effort'
import { effectiveChatModel, pendingChatModel, setPendingChatModel } from '@/lib/chat-model'
import type { ChatMessage } from '@/lib/chat-types'
import { providerModelsOptions, type PickerModels } from '@/lib/model-picker'
import { queryKeys } from '@/lib/query-keys'
import { matchOption } from '@/lib/voice-answers'
import { ApiError } from '../../api/client'
import type { Agent, Answer, ChatFile, Queued, Status, Step } from '../../api/types'
import { chatSession, openQuestion, useConversation } from '../../app/conversation'
import { startChat } from '../../app/openChat'
import { usePreference } from '../../app/preferences'
import { forgetLinkNote, linkNote } from '../../app/promptLink'
import { queryClient } from '../../app/queryClient'
import { isChatPage } from '../../app/pages'
import { chatPath, getRoute, navigate, pagePath, speakPath } from '../../app/router'
import { changeChat, isBusyStatus, readStatus, restartAgent, useStore } from '../../app/store'
import { canListen } from '../../app/voice/microphone'
import { startTalk, useTalk, type Prepare } from '../../app/voice/talk'
import { useVoice, voicePrefs } from '../../app/voice/voice'
import { toastError } from '../../ui/Toast'
import { planNames } from '@/lib/usage-plans'
import { answer, find, goalArgs, goalText, parse, useCommands } from './commands'
import { modelChanges, toShared, type Said } from './messages'
import { useModelNames } from './models'
import { PlanLeft } from './PlanLeft'
import { Popup } from './Popup'
import { sharedAgent } from './sharedAgent'
import { AgentStrip, IssueStrip, lockedBy, ResumeStrip, StartedBy } from './Strips'
import { ListenButton, TalkPill, VoiceSetup, voiceReady } from './Voice'

// The chat itself is the hosted product's (shared/). This gives it this app's
// messages, and takes what the owner does in it to this app's server.

export const sample = 'Summarize the sample meeting notes and list the action items.'
export const sampleOwner = 'Who owns the second item?'

type Props = { agent: string; id: string; name: string; status: Status; /** Out loud, in the cockpit. */ speak?: boolean }

const Cockpit = lazy(() => import('./Cockpit'))

export const Conversation = (props: Props) => <QueryClientProvider client={queryClient}><Chat {...props}/></QueryClientProvider>

function Chat({ agent, id, name, status, speak }: Props) {
  const { session, loaded, error, messages, queue, draft, more, live, arrived } = useConversation(agent, id)
  const chats = useStore(s => s.chats[agent])
  const chat = chats?.find(c => c.id === id)
  const known = useStore(s => s.agents.find(a => a.id === agent))
  const lost = useStore(s => s.offline)
  const onDevice = useStore(s => !!s.onDevice)
  const suggest = usePreference('suggestions', true)
  const { commands, ready: commandsRead } = useCommands(agent, status, onDevice)
  const modelName = useModelNames()
  const voice = useVoice()
  const [infos, setInfos] = useState<ChatMessage[]>([])
  const [switched, setSwitched] = useState<{ label: string; at: number }>()
  const [said, setSaid] = useState<Record<string, Said>>({})
  const [note, setNote] = useState(() => linkNote(id))
  const [dismissed, setDismissed] = useState<string>()
  const made = useRef(0)
  const replay = status.mode === 'replay'
  const busy = !!chat?.running
  const last = messages.at(-1)
  const question = openQuestion(live)
  const locked = lockedBy(known?.status)
  const settled = loaded && !busy && !live && !locked

  // The model and effort buttons read these from the shared chat's own cache.
  useEffect(() => { queryClient.setQueryData(queryKeys.sessions(agent), sessionsOf(agent)) }, [agent, chats])
  useEffect(() => { void queryClient.invalidateQueries({ queryKey: queryKeys.providerModels(agent) }) }, [agent, known?.status, status.configured, status.connected])
  // A pick made before the chat existed went along with its first message.
  useEffect(() => {
    if (chat?.model) setPendingChatModel(agent, id, undefined)
    if (chat?.effort) setPendingChatEffort(agent, id, undefined)
  }, [agent, id, chat?.model, chat?.effort])

  const inform = (content: string) => setInfos(all => [...all, { id: 'info' + ++made.current, role: 'info', content, at: Math.max(Date.now(), messages.at(-1)?.at ?? 0) }])

  /** What the message that starts a chat takes along. */
  const starter = () => {
    const model = pendingChatModel(agent, id), effort = pendingChatEffort(agent, id)
    const provider = queryClient.getQueryData<PickerModels>(queryKeys.providerModels(agent))?.provider
    return { ...(model && provider && { model, modelProvider: ownProvider(provider) }), ...(effort && { effort }) }
  }
  const box = useRef<ComposerHandle | null>(null)

  /** What was said goes along with the files in the box. The name of a button
   * under the last reply does what pressing it does. */
  const prepare: Prepare = async (text, tell) => {
    const last = [...session.get().messages].reverse().find(m => m.role === 'assistant')
    const options = last ? parseDecisions(last.text).decisions.flatMap(d => d.options) : []
    const picked = matchOption(text, options.map(o => o.label), voicePrefs(agent)?.language)
    let taken = box.current?.takeAttachments()
    for (let tries = 0; taken?.uploading && tries < 120; tries++) {
      tell('Waiting for your upload to finish…')
      await new Promise(resolve => setTimeout(resolve, 250))
      taken = box.current?.takeAttachments()
    }
    tell()
    return { ...takeFiles([picked === null ? text : options[picked].send, taken?.markers].filter(Boolean).join('\n\n')), ...starter() }
  }
  const prepares = useRef(prepare)
  prepares.current = prepare
  const talk = useTalk(agent, id)
  const interim = useSyncExternalStore(talk?.subscribe ?? never, () => talk?.get().interim ?? '')
  // Leaving the chat ends the conversation in it, and the reply goes on. Speak
  // and Chat are the same chat: it goes on from one to the other.
  useEffect(() => {
    if (!talk) return
    talk.prepare = (text, tell) => prepares.current(text, tell)
    return talk.shown(() => { const now = getRoute(); return isChatPage(now.page) && now.agent === agent && now.session === id })
  }, [talk, agent, id])
  const startTalking = () => { if (voiceReady()) startTalk(agent, id, (text, tell) => prepares.current(text, tell)) }

  async function post(message: string, files: ChatFile[] = [], goal?: { goal: true; goalTurns?: number }) {
    const input = { message, files, suggestions: suggest, ...goal, ...starter() }
    // What the server still had to say about this chat must not undo this.
    if (!loaded) await session.load()
    try { await session.send(input) }
    catch (error) {
      // Deleted elsewhere while it was open here. The message starts a new one.
      if (error instanceof ApiError && error.status === 404) return chatSession(agent, startChat(agent)).send(input)
      // The model was disconnected meanwhile. The screen then says so.
      if (error instanceof ApiError && error.body?.code === 'provider_missing') void readStatus(agent)
      throw error
    }
  }

  async function stopGoal() {
    try { await session.stopGoal(); return true }
    catch (error) { toastError('Couldn’t stop the goal', error); return false }
  }

  /** Answers a command in the page. False when it is for the agent. */
  function run(message: string): boolean | Promise<void> {
    const typed = parse(message)
    if (!typed) return false
    const command = find(typed.name, commands)
    // A skill, or a word only the demo knows.
    if (command?.skill || (!command && (replay || !commandsRead))) return false
    const { args } = typed
    if (!command) inform(`Unknown command \`/${typed.name}\`. Type \`/help\` to see available commands.`)
    else if (command.name === 'new') startChat(agent)
    else if (command.name === 'restart') {
      if (!known || isBusyStatus(known)) inform(`**${name}** is already on its way.`)
      else {
        inform(known.status === 'stopped' || known.status === 'idle' || known.status === 'failed' ? `Starting **${name}**…`
          : `Restarting **${name}**. This takes about a minute; the composer unlocks when it is back.`)
        void restartAgent(known)
      }
    } else if (command.name === 'goal') {
      if (!args || /^status$/i.test(args)) inform(goalText(chat?.goal))
      else if (/^(stop|cancel|clear|pause)$/i.test(args)) {
        if (chat?.goal?.state !== 'active') inform('No goal is running in this conversation.')
        else void stopGoal().then(ok => { if (ok) inform('Goal stopped. The agent won’t start another turn on it.') })
      } else {
        const { text, turns } = goalArgs(args)
        if (text) return post(text, [], { goal: true, ...(turns && { goalTurns: turns }) })
        inform('Say what the goal is: `/goal 40 turns: edit all the clips`.')
      }
    } else void answer(command.name, args, { agent: known ?? ({ id: agent, name } as Agent), status, commands }).then(inform)
    return true
  }

  /** `body` is what the box holds, its files included. It gets that back when this fails. */
  async function send(body: string) {
    try {
      const { message, files } = takeFiles(body)
      session.saveDraft('')
      const ran = !files.length && !question && run(message)
      if (ran) await ran
      else await post(message, files)
    } catch (error) { toastError('Couldn’t send', error); throw error }
  }

  const respond = useCallback((stepId: string, answer: Answer, shown: string) => {
    setSaid(all => ({ ...all, [stepId]: { answer: shown } }))
    session.respond({ id: stepId } as Step, answer).catch(error =>
      setSaid(all => ({ ...all, [stepId]: { error: error instanceof Error ? error.message : 'Couldn’t send your answer' } })))
  }, [session])

  const trySend = (message: string) => void send(message).catch(() => {})
  const stop = () => void session.stop().catch(error => toastError('Couldn’t stop the reply', error))
  const resume = () => void session.resume().catch(error => toastError('Couldn’t continue', error))
  const queued = queue.map((item: Queued) => ({ id: item.id, text: item.text || item.files?.map(f => f.name).join(', ') || '' }))

  // An explained error goes to the top, where its fix fits.
  const continuesAt = busy ? undefined : chat?.continuesAt
  const issue = last?.error && (last.error.fix || last.error.action) && (dismissed !== last.id || continuesAt) ? last.error : undefined
  const calm = suggest && settled && !queue.length
  // They belong to the moment a reply lands, not to a chat opened later.
  const replies = !calm || last?.role !== 'assistant' || last.error || last.id !== arrived ? undefined
    : replay ? [messages.at(-2)?.text === sample ? sampleOwner : sample] : last.suggestions

  const shown = useMemo(() => {
    const list: ChatMessage[] = []
    let asked: number | undefined, note: string | undefined
    for (const m of live ? [...messages, live] : messages) {
      if (m.role === 'note') { note = m.text; continue }
      const final = m === last
      list.push(toShared(m, { chat: id, live: m === live, lost, quiet: final && !!issue, asked, note, said, suggestions: final ? replies : undefined }))
      asked = m.role === 'user' ? m.at : undefined
      note = undefined
    }
    if (!infos.length) return list
    return [...list, ...infos].sort((a, b) => (a.at ?? 0) - (b.at ?? 0))
    // The suggestions are made anew each time, and mean the same.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [messages, live, lost, issue, said, infos, id, replies?.join('\n')])

  const changes = useMemo(() => modelChanges(messages).map(c => ({ label: modelName(c.model), at: c.at })), [messages, modelName])
  // Shown at once. The replies tell the same from then on.
  const newest = [...messages].reverse().find(m => m.role === 'assistant')?.at ?? 0
  const speaks = !!voice?.available && canListen() && !talk && !speak

  const conversation = <>
      <AgentStrip agent={agent} state={known?.status} status={status} lost={lost} busy={busy}/>
      {issue && <IssueStrip error={issue} continuesAt={continuesAt} onCancel={session.stop} onDismiss={() => setDismissed(last!.id)}/>}
      {busy && (known?.status === 'restarting' || known?.status === 'starting') && <ResumeStrip onCancel={session.stop}/>}
      {chat?.archived && <ArchivedChatBanner onUnarchive={() => void changeChat(agent, id, { archived: false })}/>}
      {talk && known && !speak && <TalkPill talk={talk} agent={known} onExpand={() => navigate(speakPath(agent, id), { phone: 'workspace' })}/>}
      {!more && messages[0]?.role === 'user' && messages[0].from === name && <StartedBy name={name}/>}
      <ChatContent agentName={name} agentId={agent} agent={known && sharedAgent(known)} sessionKey={id}
        messages={shown} modelChanges={switched && switched.at > newest ? [...changes, switched] : changes}
        onModelSwitched={label => setSwitched({ label, at: Date.now() })}
        isStreaming={busy} loading={!loaded && !error} onLoadOlder={more ? () => session.loadMore() : undefined}
        empty={error && !loaded ? <div className="flex h-full items-center justify-center p-4" role="alert"><button type="button" onClick={() => session.load()}
          className="flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground"><RefreshCw className="size-3.5"/>{error} Try again</button></div> : undefined}
        onSend={send} onStop={stop}
        onApprove={(step, choice) => respond(step, choice, choice)}
        onAnswer={(step, _, text, options) => respond(step, options ?? text, text)}
        replyNote={m => m.id === last?.id && settled && last.error?.code === 'interrupted' && <p role="alert" className="text-[12px] text-red-400">{m.error}{' '}
          <button type="button" className="font-medium underline underline-offset-2 hover:opacity-80" onClick={resume}>Continue</button></p> || undefined}
        replyExtras={m => m.copyText ? <ListenButton id={m.id} text={m.copyText} agent={agent}/> : null}
        queued={queued} onUnqueue={item => void session.unqueue(item).catch(error => toastError('Couldn’t remove that message', error))}
        onSteer={item => void session.sendNow(item).catch(error => toastError('Couldn’t send', error))}
        aboveComposer={<>
          {chat?.goal && <GoalChip goal={{ ...chat.goal, turns_used: chat.goal.used, max_turns: chat.goal.max }} onStop={() => void stopGoal()}/>}
          {replay && calm && !messages.length && <ReplayStart onPick={trySend}/>}
        </>}
        disabled={!!locked} disabledReason={locked} commands={commands.map(({ skill, ...c }) => ({ ...c, kind: skill ? 'skill' : 'builtin' }))}
        draft={{ text: draft, note, onDismissNote: () => { forgetLinkNote(id); setNote(undefined) }, onChange: text => {
          session.saveDraft(text)
          if (note && !text) { forgetLinkNote(id); setNote(undefined) }
        } }}
        composerExtras={replay ? <ReplayPill onPick={trySend}/> : status.managed && status.configured && <ModelExtras agent={agent} chat={id} busy={busy}/>}
        composerHandle={box} composerCompact={speak} allowDictation={!talk && !locked && !speak} liveSpeech={speak ? '' : interim}
        onStartCall={speaks ? startTalking : undefined}/>
  </>

  return <section className="az-conversation" aria-label={speak ? 'Speak' : 'Chat'}>
    {!speak ? <div className="tw flex min-h-0 flex-1 flex-col">{conversation}</div>
      : known && <Suspense fallback={null}><Cockpit talk={talk} agent={known} chat={id} messages={shown} error={last?.error?.message}
        unsupported={!voice?.available ? voice?.reason ?? (!voice && status.managed && !onDevice ? 'One moment…' : 'Speak needs agents that run in Live.') : canListen() ? undefined : 'This browser can’t use the microphone on this page. Open Azaris on the computer it runs on, or at an https address.'}
        onStart={() => talk ? void talk.resume() : startTalking()}
        onExit={() => {
          if (talk?.get().phase === 'paused') talk.end()
          navigate(chatPath(agent, id), { phone: 'workspace' })
        }}>{conversation}</Cockpit></Suspense>}
    <VoiceSetup/>
  </section>
}

const never = () => () => {}

/** After the model and its effort: what is left of the plan they run on. */
function ModelExtras({ agent, chat, busy }: { agent: string; chat: string; busy: boolean }) {
  const { data, isPending } = useQuery(providerModelsOptions(agent))
  const chosen = useStore(s => s.chats[agent]?.find(c => c.id === chat))
  // With no list to pick from there is no model button either.
  if (!data?.models.length) return isPending ? null : <button type="button" onClick={() => navigate(pagePath('agent-settings', agent) + '#ai-model')}
    className="ml-1.5 flex h-8 min-w-0 max-w-52 items-center rounded-full px-2.5 text-[13px] text-muted-foreground transition-colors hover:bg-muted-foreground/10 hover:text-foreground">
    <span className="truncate">{data?.model || 'Model settings'}</span></button>
  const provider = ownProvider(data.provider)
  if (!(provider in planNames)) return null
  const model = effectiveChatModel(data, { chat_model: chosen?.model, chat_model_provider: chosen?.modelProvider }, pendingChatModel(agent, chat)) || data.model
  return <PlanLeft key={provider} provider={provider} model={data.models.find(m => m.id === model)?.name ?? model} busy={busy}/>
}

const option = 'flex w-full items-center rounded-lg px-2.5 py-2 text-left text-[13px] text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground'

const ReplayPill = ({ onPick }: { onPick: (text: string) => void }) => <Popup label="Synthetic replay · No AI calls" trigger="Replay">
  <p className="px-2.5 py-1.5 text-[12px] text-muted-foreground/70">Synthetic replay · No AI calls</p>
  <button type="button" className={option} onClick={() => onPick(sample)}>Summarize meeting notes</button>
  <button type="button" className={option} onClick={() => onPick(sampleOwner)}>Find the task owner</button>
</Popup>

const ReplayStart = ({ onPick }: { onPick: (text: string) => void }) => <div className="mx-auto w-full max-w-5xl px-3">
  <p className="mb-2 text-[13px] text-muted-foreground">Try a scripted chat with fictional data. No AI account needed.</p>
  <div role="group" aria-label="Start a Replay demo" className="mb-2 flex flex-wrap gap-1.5">
    {[['Summarize meeting notes', sample], ['Try a follow-up question', '/ask']].map(([text, sent]) => <button type="button" key={text} onClick={() => onPick(sent)}
      className="rounded-2xl border border-border bg-card/40 px-3 py-1 text-[13px] text-foreground/85 transition-colors hover:border-primary/40 hover:bg-muted/50 hover:text-foreground">{text}</button>)}
  </div>
</div>
