import { useSyncExternalStore } from 'react'
import type { Message, Step } from '../../api/types'
import { matchApproval, matchOption, optionSpoken } from '@/lib/voice-answers'
import { SECRET_VOICE_ACTIVITY, secretVoicePrompt } from '@/lib/secret-requests'
import { speakLanguage } from '@/lib/speak-languages'
import { ApiError } from '../../api/client'
import { chatSession, type ChatSession, type SendInput } from '../conversation'
import { enabled, speakWait } from '../preferences'
import { findChat, subscribe as onStore } from '../store'
import { Blips } from './blips'
import { interrupts, isTalk } from './interrupt'
import { Listener } from './listener'
import { openMicrophone, type Microphone } from './microphone'
import { Player } from './player'
import { cut, unstuck } from './speechText'
import { leaveTurn, takeTurn } from './turn'
import { hear, speak, voicePrefs, warmVoice } from './voice'

// A spoken conversation in one chat. Each side's words land in the chat like
// typed ones, so nothing is lost when it ends. The microphone stays on while
// the agent works and speaks, and talking over it stops it. When the agent asks
// for something, that is read out and the next words are the answer.

export type TalkPhase = 'connecting' | 'listening' | 'thinking' | 'speaking' | 'paused'
export type TalkState = {
  phase: TalkPhase
  muted: boolean
  /** The agent's voice is off. Its replies are only in the chat. */
  silent: boolean
  /** A turn ends with a button. */
  manual: boolean
  /** What was said and not sent yet, and what was sent last. */
  interim: string
  said: string
  /** How long the last reply took to be heard, in milliseconds. */
  latency?: number
  since?: number
  note?: string
  error?: string
}

/** What was said as it is sent: with files, or as the button it names. `tell`
 * says why that takes a while. */
export type Prepare = (text: string, tell: (note?: string) => void) => Promise<SendInput>

const alone = 5 * 60_000 // without a word: a microphone nobody thinks of any more
/** Silence that ends what somebody says, and longer after a word that asks for another. */
const pause = 750, midway = 1700
const unfinished = /(?:^|\s)(?:and|or|but|so|because|if|when|that|which|the|a|an|to|of|for|with|from|in|on|at|by|my|your|is|are|was|um+|uh+|like|y|o|pero|que|et|ou|mais|e|ma|che|mas|para|with the)[.,…]*$|[,:;…-]$/i

/** Between two things said about the tools at work, which can be many. */
const apart = 30_000
function doing({ tool, label }: Step, language: string) {
  if (language !== 'en') return speakLanguage(language).oneMoment
  if (tool === 'long_chat') return "I'm catching up on our earlier conversation."
  return /^[A-Z][a-z]+ing /.test(label) ? `I'm ${label[0].toLowerCase()}${label.slice(1)}.` : "I'm working on it."
}

/** What the agent asks for, as it is read out. */
function promptOf(step: Step, language: string) {
  const { label, detail, plain, choices = [] } = step, { approvalAsk, optionsLead } = speakLanguage(language)
  if (step.kind === 'secret') return secretVoicePrompt(step)
  if (step.kind === 'question') return [label, choices.length && `${optionsLead} ${choices.map(optionSpoken).join(', ')}.`].filter(Boolean).join('\n')
  const what = [plain, label, detail].map(text => text?.trim().replace(/[.!?\s]+$/, '')).find(Boolean) ?? 'This action'
  return `${what}.${step.unclear ? ' It may do more than that. The whole command is on its card.' : ''} ${approvalAsk}`
}

export class Talk {
  private wait = speakWait()
  private state: TalkState = { phase: 'connecting', muted: false, silent: false, manual: this.wait === 'manual', interim: '', said: '' }
  private listeners = new Set<() => void>()
  private session: ChatSession
  private player: Player
  private blips = new Blips(() => this.player.audio)
  private listener?: Listener
  private mic?: Microphone
  private stops: (() => void)[] = []
  private over = false
  private opening = false

  /** What was said and not sent yet. */
  private heard: string[] = []
  private sending = false
  /** The owner said with the button that it was all. */
  private finished = false
  /** The talk going on stopped the agent already. */
  private cutting = false
  /** The reply that is read aloud: its ID, how far, and what was seen of it. */
  private reply?: { id: string; at: number; seen: string; began: boolean }
  /** What was said about the work on it: how far each thought was read, the
   * tools that were seen, the phrases used and when the last one was. */
  private work = { id: '', thoughts: new Map<string, string>(), tools: new Set<string>(), phrases: new Set<string>(), at: 0 }
  /** Replies that are not read (any more). */
  private passed = new Set<string>()
  private spoken = ''
  /** What the agent waits for. */
  private card?: { step: Step; answered?: boolean }
  /** The card read out last. A reply that is told again brings it back. */
  private asked?: { step: Step; answered?: boolean }
  /** Why what was said isn't sent yet. */
  private holdup?: string
  private sentAt = 0
  private pages = 0

  constructor(readonly agent: string, readonly chat: string, public prepare: Prepare) {
    this.session = chatSession(agent, chat)
    this.player = new Player((text, signal) => speak(text, agent, { signal }), {
      onSay: (text, aside) => {
        this.spoken += ' ' + text
        if (this.sentAt && !aside) {
          this.set({ latency: Date.now() - this.sentAt })
          this.sentAt = 0
        }
        this.show()
      },
      onIdle: error => { error ? this.pause('The voice stopped working. ' + words(error)) : this.show() },
    })
  }

  get = () => this.state
  subscribe = (update: () => void) => {
    this.listeners.add(update)
    return () => { this.listeners.delete(update) }
  }
  private set(change: Partial<TalkState>) {
    const next = { ...this.state, ...change }
    if ((Object.keys(next) as (keyof TalkState)[]).every(k => next[k] === this.state[k])) return
    this.state = next
    this.listeners.forEach(update => update())
  }

  /** Call it from a click: the browser may ask for the microphone. */
  async start() {
    takeTurn(this.end)
    this.player.open()
    // Replies from before this conversation are not read out.
    for (const m of this.session.get().messages) this.passed.add(m.id)
    const live = this.session.get().live
    if (live) this.passed.add(live.id)
    this.stops = [this.session.open(), this.session.keepReading(), this.session.subscribe(this.follow), onStore(this.show)]
    await this.listen()
  }

  private async listen() {
    if (this.opening) return
    this.opening = true
    this.set({ phase: 'connecting', error: undefined })
    warmVoice(this.agent)
    let mic: Microphone
    try {
      mic = await openMicrophone(frame => {
        const { listener } = this
        if (!listener) return
        listener.frame(this.state.muted ? { samples: new Int16Array(frame.samples.length), level: 0 } : frame)
        this.turn(listener)
      }, reason => this.pause(reason))
    } catch (error) { this.opening = false; return this.pause(words(error)) }
    this.opening = false
    if (this.over || this.state.phase === 'paused') return mic.close()
    this.mic = mic
    this.set({ since: this.state.since ?? Date.now(), phase: 'listening' })
    this.show()
  }

  private ears({ rate }: Microphone) {
    return new Listener(samples => hear(samples, rate, this.agent), {
      onText: text => {
        if (!this.cutting && this.busy) {
          if (!interrupts(text, this.spoken)) return
          this.cutting = true
          this.hush()
        }
        this.set({ interim: [...this.heard, text].join(' ') })
      },
      onDone: text => {
        // While the agent has its turn, only what stops it counts.
        const counts = this.cutting || !this.busy || interrupts(text, this.spoken)
        this.cutting = false
        if (counts && (isTalk(text) || this.heard.length)) {
          this.hush()
          if (text) this.heard.push(text)
        }
        this.set({ interim: this.heard.join(' ') })
      },
      onError: error => this.pause(words(error)),
    })
  }

  /** Forget what was said and not sent, also what is still being written down. */
  private deafen() {
    this.listener?.close()
    this.listener = undefined
    this.heard = []
    this.cutting = this.finished = false
    this.set({ interim: '' })
  }

  /** Reads out what the agent asks for and listens for the answer. Only words
   * said after all of the question can be one: what was said before, or while
   * it is read, never says yes to anything. A password is typed, so nothing is
   * heard until its card is gone. */
  private attend() {
    const step = this.session.get().live?.steps?.find(s => s.status === 'pending')
    if (step?.id !== this.card?.step.id) {
      const again = step && step.id === this.asked?.step.id
      this.card = again ? this.asked : step && { step }
      if (step && !again) {
        this.asked = this.card
        this.deafen()
        this.say(cut(promptOf(step, this.language), 0, { flush: true }).pieces)
      }
    }
    if (step && (step.kind === 'secret' || this.player.busy)) { if (this.listener) this.deafen() }
    else if (this.mic) this.listener ??= this.ears(this.mic)
  }

  private get language() { return voicePrefs(this.agent)?.language ?? 'en' }

  /** The agent has its turn: it works on a reply or reads one out. */
  private get busy() { return this.player.busy || this.waiting }
  private get waiting() {
    const { card } = this, asks = card && !card.answered && card.step.kind !== 'secret'
    return this.sending || (this.running && !asks)
  }
  private get running() { return !!findChat(this.agent, this.chat)?.running }

  /** Sends what was said once it sounds finished. */
  private turn(listener: Listener) {
    if (!listener.settled) return
    if (!this.busy && listener.quietMs > alone) return this.pause('Paused after a long silence.')
    // One after the other: what was said last can still wait for a file.
    if (this.sending || this.card?.answered) return
    const text = this.heard.join(' '), { finished, wait } = this
    this.finished = false
    if (!text) return
    const least = finished ? 0 : wait === 'manual' ? Infinity : wait === 'auto' ? unfinished.test(text) ? midway : pause : Number(wait)
    if (listener.quietMs >= least) void this.send(text)
  }

  /** The button that ends a turn. */
  finish() {
    this.finished = true
    this.listener?.cutHere()
  }

  private async send(text: string) {
    const { card } = this, { live } = this.session.get()
    this.heard = []
    this.sending = true
    this.spoken = ''
    if (live && !card) this.passed.add(live.id)
    this.set({ interim: '', said: text, error: undefined })
    this.show()
    try {
      if (card) await this.answer(card, text)
      else {
        const input = await this.prepare(text, note => { this.holdup = note; this.show() })
        this.sentAt = Date.now()
        // It stops a reply. It is no answer to what that asked meanwhile.
        await this.session.send({ ...input, ...spokenTurn, ...(this.running && { steer: true }) })
      }
    } catch (error) {
      this.pause(`“${text}” couldn’t be sent. ` + words(error))
    }
    this.holdup = undefined
    this.sending = false
    this.show()
  }

  private async answer(card: { step: Step; answered?: boolean }, text: string) {
    const { step } = card, { language } = this, choices = step.choices ?? []
    let answer = text
    if (step.kind === 'approval') {
      const intent = matchApproval(text, language)
      if (!intent || (intent === 'approve' && choices.length && !choices.includes('once'))) {
        // No yes and no no: a message for later. The card stays as it is.
        await this.session.send({ message: text, ...spokenTurn })
        return this.say([speakLanguage(language).approvalAsk])
      }
      answer = intent === 'approve' ? 'once' : 'deny'
    } else answer = choices[matchOption(text, choices, language) ?? -1] ?? text
    card.answered = true
    this.sentAt = Date.now()
    try { await this.session.respond(step, answer) }
    // Somebody was faster, or the reply is over.
    catch (error) { if (!(error instanceof ApiError && error.status === 409)) throw error }
  }

  /** The owner speaks: be quiet, and don't go on with this reply later. */
  private hush() {
    this.player.stop()
    const { live } = this.session.get()
    // An answer lets the reply go on, and that is heard too.
    if (!this.card) {
      if (this.reply) this.passed.add(this.reply.id)
      this.reply = undefined
      if (live && live.id !== 'live') this.passed.add(live.id)
    }
    this.show()
  }

  /** Reads the reply aloud as it is written. */
  private follow = () => {
    if (this.over || this.state.phase === 'paused') return this.show()
    const { live, messages } = this.session.get()
    const last = messages.at(-1)
    const now = live && live.id !== 'live' ? live : last?.role === 'assistant' ? last : undefined
    if (now?.stopped && this.reply?.id === now.id) this.hush()
    else if (now && !now.stopped && !this.passed.has(now.id)) this.read(now, now !== live)
    this.show()
  }

  private read(message: Message, done: boolean) {
    if (this.reply?.id !== message.id) this.reply = { id: message.id, at: 0, seen: '', began: false }
    const reply = this.reply!, { text } = message
    // The reply can be told again from its start, or lose its last line.
    if (!text.startsWith(reply.seen)) {
      if (reply.seen.startsWith(text) && !done) return
      let same = 0
      while (same < text.length && text[same] === reply.seen[same]) same++
      reply.at = Math.min(reply.at, same)
    }
    reply.seen = text
    // What comes before a tool call is said while the tool works.
    const tool = message.steps?.filter(s => s.kind !== 'thinking').reduce((at, s) => Math.max(at, s.pos ?? 0), 0) ?? 0
    const say = (upTo: number, flush: boolean) => {
      const { pieces, to } = cut(text.slice(0, upTo), reply.at, { flush, eager: !reply.began })
      reply.at = to
      if (pieces.length) reply.began = true
      this.say(pieces)
    }
    if (tool > reply.at) say(tool, true)
    if (!done) this.narrate(message)
    say(text.length, done)
    if (done) {
      this.passed.add(message.id)
      this.reply = undefined
    }
  }

  private say(pieces: string[], aside?: boolean) {
    if (!this.state.silent) this.player.say(pieces, aside)
  }

  /** What is said while the agent works: its thoughts, or a few words about
   * a tool. It waits for the voice, and the reply goes before it. */
  private narrate({ id, steps = [], text }: Message) {
    if (this.work.id !== id) this.work = { id, thoughts: new Map(), tools: new Set(), phrases: new Set(), at: 0 }
    const { work } = this, { progress = 'off', language = 'en' } = voicePrefs(this.agent) ?? {}
    let told = false, before = 0
    for (const step of steps) {
      const pos = step.pos ?? 0
      if (step.kind === 'thinking' && progress === 'thoughts') {
        told = true
        const thought = unstuck(step.detail ?? ''), read = work.thoughts.get(step.id) ?? ''
        // Once there is more of the reply, or other words for it, it is old.
        const old = text.length > pos || !thought.startsWith(read)
        const { pieces, to } = old ? { pieces: [], to: thought.length } : cut(thought, read.length, { flush: step.status !== 'running' })
        work.thoughts.set(step.id, thought.slice(0, to))
        this.say(pieces, true)
      } else if (step.kind === 'tool') {
        const known = work.tools.has(step.id) || step.status !== 'running'
        work.tools.add(step.id)
        const quiet = !told && pos === before && step.tool !== 'clarify'
        told = false
        before = pos
        const phrase = doing(step, language)
        if (known || !quiet || progress === 'off' || work.phrases.has(phrase) || Date.now() - work.at < apart) continue
        work.phrases.add(phrase)
        work.at = Date.now()
        this.say([phrase], true)
      }
    }
  }

  private show = () => {
    if (this.over || this.state.phase === 'paused' || this.state.phase === 'connecting') return
    this.attend()
    const { live } = this.session.get(), asks = !this.card?.answered && this.card?.step.kind
    const tool = [...live?.steps ?? []].reverse().find(s => s.kind === 'tool' && s.status === 'running')
    const phase = this.player.busy ? 'speaking' : this.waiting ? 'thinking' : 'listening'
    if (phase !== 'thinking' || asks || this.state.silent) this.blips.stop()
    // Between two sentences there can be a short gap without any.
    else if (enabled('thinking-sound', true)) this.blips.start(this.state.phase === 'speaking' ? 1200 : 400)
    this.set({
      phase,
      note: this.holdup ?? (asks === 'approval' ? 'Waiting for you — say yes or no' : asks === 'secret' ? SECRET_VOICE_ACTIVITY : asks ? 'Waiting for your answer' : tool?.label),
    })
  }

  mute(muted: boolean) { this.set({ muted }) }

  /** The agent's voice off or on. The rest of a reply can still be heard. */
  silence(silent: boolean) {
    this.set({ silent })
    if (silent) this.player.stop()
    this.show()
  }

  private pause(error?: string) {
    if (this.over) return
    this.mic?.close()
    this.mic = this.card = this.asked = this.holdup = undefined
    this.deafen()
    this.player.stop()
    this.blips.stop()
    this.set({ phase: 'paused', note: undefined, error })
  }

  resume() {
    if (this.state.phase !== 'paused') return
    takeTurn(this.end)
    this.player.open()
    for (const m of this.session.get().messages) this.passed.add(m.id)
    return this.listen()
  }

  /** A page shows this conversation. Returns how to say that it went: it ends
   * then, unless `moves` knows of another page that is about to show it. */
  shown(moves: () => boolean) {
    this.pages++
    const last = () => { if (!this.pages) this.end() }
    return () => {
      this.pages--
      if (moves()) setTimeout(last, 3000)
      else last()
    }
  }

  /** Hang up. A reply that is being written goes on in the chat. */
  end = () => {
    if (this.over) return
    this.pause()
    this.over = true
    this.player.close()
    this.stops.forEach(stop => stop())
    leaveTurn(this.end)
    open = undefined
    openListeners.forEach(update => update())
  }
}

const spokenTurn = { voice: true, suggestions: false }
const words = (error: unknown) => error instanceof Error ? error.message : 'Try again.'

let open: Talk | undefined
const openListeners = new Set<() => void>()

/** Start talking in this chat. */
export function startTalk(agent: string, chat: string, prepare: Prepare) {
  open?.end()
  const talk = open = new Talk(agent, chat, prepare)
  openListeners.forEach(update => update())
  void talk.start()
  return talk
}

/** The conversation that is on in this chat. */
export function useTalk(agent: string, chat: string) {
  const talk = useSyncExternalStore(update => { openListeners.add(update); return () => { openListeners.delete(update) } }, () => open)
  return talk?.agent === agent && talk.chat === chat ? talk : undefined
}
