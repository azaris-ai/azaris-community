// The shapes the shared code expects from the server. src/host/lib/api.ts
// makes them out of what this app's server says.

export interface AgentOutput {
  id: string
  filename: string
  content_type: string
  size: number
  channel: string
  source_path: string
  created_at: string
  /** Shows the file, saves it, and says where it can be embedded from. */
  url: string
  download_url: string
  link_url: string
  /** When the owner starred it as final. */
  final_at?: string | null
}

/** `live` is an agent that is simply running. */
export type AgentStatus = 'live' | 'offline' | 'idle' | 'provisioning' | 'starting' | 'restarting' | 'stopping' | 'stopped' | 'failed'
export interface Agent {
  id: string
  name: string
  color: string
  emoji?: string
  avatar_key?: string
  /** The badge beside its name. */
  label?: string
  status: AgentStatus
  created_at?: string
  host_agent_id?: string
}

export interface ChatSessionSummary {
  id: string
  session_key: string
  title: string
  pinned: boolean
  archived: boolean
  unread: boolean
  /** How many messages, where they are counted. */
  unread_count?: number
  /** The agent opened it, not the owner. */
  agent_started: boolean
  /** "updates" for the one that gathers what the agent did on its own, where
   * that is a conversation. */
  kind?: string
  last_message?: string
  last_role?: 'user' | 'assistant'
  updated_at: string
  chat_model?: string
  chat_model_provider?: string
  chat_effort?: string
}

/** Nothing here depends on a plan. */
export interface MePlan { status?: string; locked?: string[] }

// Files

export type ChangeSource = 'customer' | 'admin' | 'agent' | 'system'

export type LearningEventStatus = 'needs_review' | 'dismissed' | 'pinned' | 'reverted'
/** A change the agent made to its notebook. */
export interface LearningEvent {
  id: string
  display_path: string
  source: ChangeSource
  new_revision_id: string
  status: LearningEventStatus
  summary?: string
  /** The notes it wrote and the ones it took out. */
  added?: string[]
  removed?: string[]
  created_at: string
}

export interface FileSpec {
  /** As the page names it, e.g. Identity/SOUL.md. */
  display_path: string
  /** Where the agent finds it. */
  runtime_path: string
  category: string
  editable_by_customer: boolean
  max_bytes?: number
}

/** Shipped with Azaris, shared by all the agents, or this agent's own. */
export type SkillOrigin = 'bundled' | 'shared' | 'local' | 'template'

export interface FileNode extends FileSpec {
  exists: boolean
  size: number
  sha256?: string
  /** On a skill's files: where it came from, its name, and its folder. */
  origin?: SkillOrigin
  skill?: string
  skill_dir?: string
}

/** A skill this agent could have. */
export interface SharedSkill {
  slug: string
  name: string
  description: string
  dir: string
  on_agent: boolean
  /** The owner removed it from this agent. */
  excluded: boolean
  origin?: SkillOrigin
  updated_at: string
}

export interface FilesTree {
  files: FileNode[]
  /** False when the list is an old one, because the agent is asleep. */
  live: boolean
  shared_skills: SharedSkill[]
  can_manage?: boolean
  can_share?: boolean
  /** The agent has a computer whose files can be browsed. */
  machine?: boolean
}

/** `own` means it has a skill of its own by that name, which stays. */
export interface SkillShareResult {
  name: string
  status: 'ok' | 'own' | 'asleep' | 'unavailable' | 'error' | 'skipped' | 'queued'
}

export interface FileContent extends FileSpec {
  content: string
  /** Names this version of the file. */
  sha256: string
  size: number
  /** Holds a part Azaris writes, which `content` leaves out. */
  managed?: boolean
}

export interface FileRevision {
  id: string
  source: ChangeSource
  change_summary?: string
  created_at: string
}

export interface RuntimeFileEntry { path: string; size: number; viewable: boolean }
export interface RuntimeFilesListing {
  available: boolean
  reason?: string
  root?: string
  files: RuntimeFileEntry[]
  truncated?: boolean
}
export interface RuntimeFileContent { available: boolean; reason?: string; path?: string; content?: string }

// Logs and Activity

export interface RuntimeLogsResponse { available: boolean; reason?: string; file: string; content?: string }

/** Times are in seconds. */
export interface RuntimeSession {
  id: string
  source: string
  model?: string | null
  title?: string | null
  parent_session_id?: string | null
  started_at?: number
  /** Its newest message. */
  last_active_at?: number | null
  message_count?: number
  input_tokens?: number
  output_tokens?: number
  estimated_cost_usd?: number | null
  actual_cost_usd?: number | null
}
export interface RuntimeSessionMessage {
  id: string
  role: string
  content?: string | null
  tool_name?: string | null
  timestamp?: number
}
export interface RuntimeSessionsResponse {
  available: boolean
  reason?: string
  /** What the list can't say right now. */
  note?: string
  sessions?: RuntimeSession[]
}
export interface RuntimeTranscriptResponse { available: boolean; reason?: string; messages?: RuntimeSessionMessage[] }

// Routines

export type CronState = 'scheduled' | 'paused' | 'completed' | 'error'
export interface CronSchedule {
  kind: 'once' | 'interval' | 'cron'
  /** Once: when, as the owner may type it. */
  run_at?: string
  minutes?: number
  expr?: string
  display?: string
}
export interface CronJob {
  id: string
  name: string
  prompt: string
  skills?: string[]
  model?: string | null
  script?: string | null
  /** A script does the whole job. */
  no_agent?: boolean
  /** What it watches. The agent sleeps on while that stays the same. */
  monitor_script?: string | null
  monitor_url?: string | null
  schedule: CronSchedule
  schedule_display?: string
  /** The zone its times are in, when it keeps its own. */
  time_zone?: string
  repeat?: { times: number | null; completed: number }
  enabled: boolean
  /** It runs right now. */
  running?: boolean
  state: CronState
  paused_reason?: string | null
  next_run_at?: string | null
  last_run_at?: string | null
  last_status?: 'ok' | 'error' | null
  last_error?: string | null
  /** What else to know about the last run, when it did not fail. */
  last_note?: string
  last_delivery_error?: string | null
  deliver?: string
  origin?: { platform?: string; chat_name?: string | null } | null
}
export interface CronsResponse { available: boolean; reason?: string; jobs?: CronJob[] }

/** What came of a run. skipped: a check found nothing new, so the agent slept
 * on. missed: nothing ran at that time. */
export type RoutineRunOutcome = 'found' | 'nothing' | 'skipped' | 'failed' | 'missed'
export interface RoutineRunSession { id: string; at: string; outcome?: RoutineRunOutcome }
/** A routine's last week. */
export interface CronUsageJob {
  id: string
  enabled: boolean
  /** Every run, where all of them were counted. */
  runs?: number
  /** Runs that woke the agent. */
  ai_runs: number
  found: number
  found_nothing: number
  ai_runs_per_day: number
  tokens: number
  /** What the runs cost, in words, where the app prices them. */
  spent?: string
  /** It wakes the agent often, and nearly always for nothing. */
  wasteful: boolean
  warning?: 'heavy' | 'wasteful'
  warning_fix?: 'switch' | 'tighten' | 'none'
  last_run?: { at: string; outcome?: RoutineRunOutcome; session_id?: string }
  /** The newest run that woke the agent: its conversation. */
  last_session?: RoutineRunSession
}
export interface CronUsageResponse {
  available: boolean
  window_days?: number
  jobs: CronUsageJob[]
  /** The agent can rebuild a wasteful routine: offer "Make it free". */
  make_free: boolean
}

export interface RoutineDelivery {
  job_id: string
  /** Updates, in the app. */
  azaris: boolean
  /** A channel's id, '' for none, native where the runtime delivers it itself. */
  external: string
  last_delivery_error?: string
}
export interface RoutineChannel { id: string; name: string }
export interface RoutinesResponse {
  /** False where the owner can't choose where results go. */
  enabled: boolean
  routines: Record<string, RoutineDelivery>
  /** The channels that are connected now. */
  channels: RoutineChannel[]
}
