// What the server sends. Times are Unix milliseconds.

export type Mode = 'managed' | 'replay' | 'external'

export type Agent = {
  id: string
  name: string
  color: string
  /** The rest arrive once the server knows them. */
  status?: AgentStatus
  createdAt?: number
  /** It has not said hi yet. */
  new?: boolean
  /** Notes not read yet, drafts that wait for a decision, and whether a
   * routine that is on failed last time. */
  updates?: number
  review?: number
  routineFailed?: boolean
  /** What the avatar shows in place of the face. */
  emoji?: string
  letter?: boolean
  /** Changes when the picture does. The picture is at /api/agents/avatar. */
  avatar?: string
  /** The badge beside the name. */
  label?: string
  /** What the agent is for, as it wrote it down itself. */
  job?: string
}

export type AgentStatus = 'running' | 'provisioning' | 'starting' | 'restarting' | 'stopping' | 'stopped' | 'failed' | 'idle'

export type Roster = { mode: Mode; onDevice?: boolean; agents: Agent[]; crowded?: boolean }

export type Status = {
  mode: 'live' | 'replay'; connected: boolean; managed: boolean; configured: boolean
  /** Why commands and files are off, when the agents' computer isn't there. */
  computer?: string
  /** Why the last check failed. This page sets it, not the server. */
  problem?: string
}

export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max'

export type ChatSummary = {
  id: string
  title: string
  preview: string
  /** Who wrote the preview. */
  lastRole?: 'user' | 'assistant'
  updatedAt: number
  pinned: boolean
  archived: boolean
  unread: boolean
  running: boolean
  needsYou: boolean
  source: string
  model?: string
  modelProvider?: string
  effort?: Effort
  goal?: Goal
  /** When a reply that hit a usage limit is tried again by itself. */
  continuesAt?: number
}

/** Something the agent keeps working on by itself, turn after turn. */
export type Goal = {
  id: string
  text: string
  state: 'active' | 'paused' | 'done' | 'blocked' | 'limit' | 'ended'
  used: number
  max: number
  detail?: string
}

export type ChatFile = { id: string; name: string; type?: string; size?: number; by?: 'you' | 'agent' }

export type PlanItem = { text: string; status: 'pending' | 'in_progress' | 'completed' | 'cancelled' }

export type Step = {
  id: string
  /** A helper is work the agent handed to a copy of itself: the label is
   * what it was asked to find out and the detail is what it found. */
  kind: 'thinking' | 'tool' | 'approval' | 'question' | 'secret' | 'helper' | 'plan'
  label: string
  detail?: string
  tool?: string
  status: 'running' | 'done' | 'failed' | 'pending' | 'answered'
  at: number
  ms?: number
  choices?: string[]
  multi?: boolean
  answer?: string
  /** What an approval is for, in plain words. */
  plain?: string
  /** The command can do more than `plain` says. */
  unclear?: boolean
  /** The agent's own task list, as it stands. */
  plan?: PlanItem[]
  /** How much of the message's text came before this step. */
  pos?: number
}

/** What the owner said to a card. Only a private one can be declined. */
export type Answer = string | string[] | { decline: true }

export type MessageError = { code?: string; message: string; fix?: string; action?: { label: string; href: string } }

export type Message = {
  id: string
  role: 'user' | 'assistant' | 'note'
  at: number
  text: string
  files?: ChatFile[]
  steps?: Step[]
  error?: MessageError
  stopped?: boolean
  model?: string
  /** Who wrote it, when that was not the owner. */
  from?: string
  /** What set it off, when nobody asked: a routine's name. */
  routine?: string
  suggestions?: string[]
}

export type Queued = { id: string; text: string; files?: ChatFile[]; at?: number }

export type ChatDetail = { chat: ChatSummary; messages: Message[]; queue: Queued[]; draft: string; more: boolean }

export type SearchHit = { agent: string; chat: string; title: string; message?: string; snippet: string; at: number; archived?: boolean }

/** One line of /api/events. A chat event carries the chat's whole summary. */
export type LiveEvent = { type: 'ready'; agent?: undefined }
  /** The apps of all agents: a connection changed, or a sign-in ended. */
  | { type: 'apps'; agent?: undefined; app?: string; account?: string; error?: string } | { agent: string } & (
  | ({ type: 'chat' } & ChatSummary)
  | { type: 'chatDeleted'; id: string }
  | ({ type: 'agent' } & Partial<Agent> & { deleted?: boolean })
  /** `unread` counts all of the agent's updates. `preview` is set when the
   * owner should hear about it. */
  | { type: 'update'; id?: string; title?: string; preview?: string; unread?: number }
  | { type: 'review'; id?: string; title?: string; status?: string; waiting?: number }
  /** Someone rearranged the app in another window. It has no agent. */
  | { type: 'preferences'; revision?: number }
  /** The voice models came or went, or an agent got another voice. */
  | { type: 'voice' }
  | { type: 'routine'; id?: string; name?: string; failed?: boolean }
  | { type: 'document' | 'memory'; id?: string }
)

/** One line of /api/chat/stream. A page that joins late gets what it missed
 * first. `next` means another turn started right away. */
export type TurnEvent =
  | { type: 'start'; turnId: string; id: string; at: number; continues?: boolean }
  /** What came before is dropped: the reply is told again from its start. */
  | { type: 'reset' }
  | { type: 'delta'; text: string }
  | { type: 'step'; step: Step }
  | { type: 'file'; file: ChatFile }
  | { type: 'message'; message: Message }
  | { type: 'done'; next?: boolean }
  /** Nothing is running in this chat. */
  | { type: 'idle' }
  | { type: 'error'; error: MessageError; next?: boolean }
