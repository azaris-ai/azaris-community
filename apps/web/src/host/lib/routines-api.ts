import { queryKeys } from '@/lib/query-keys'
import type { DeliveryLegs } from '@/lib/queries/routines'
import type { RoutineDraft, RoutineDraftResult } from '@/lib/routine-draft'
import type {
  CronJob, CronsResponse, CronState, CronUsageJob, CronUsageResponse, RoutineChannel, RoutineRunOutcome, RoutinesResponse,
} from '@/lib/types'
import { get, post } from '../../api/client'
import { queryClient } from '../../app/queryClient'

// The Routines page's requests, answered by this app's own server.

export type Run = {
  startedAt: string
  finishedAt: string
  status: 'success' | 'failed' | 'missed'
  /** Whether it had something to say. `skipped`: a check found nothing new,
   * so the agent slept on. */
  outcome?: 'found' | 'nothing' | 'skipped'
  output: string
  deliveryError?: string
  /** The run, as a chat. Only a run that woke the agent has one. */
  chatId?: string
  model?: string
  tokens?: number
}

export type Routine = {
  id: string
  name: string
  prompt: string
  frequency: string
  at: string
  timeZone?: string
  /** As text the owner can edit. */
  schedule: string
  noUpdates?: boolean
  delivery?: string
  check?: { kind: string; target: string }
  enabled: boolean
  nextRun: string | null
  running: boolean
  /** The newest first. */
  runs: Run[]
  total: number
  week?: { runs: number; woke: number; found: number; tokens: number }
}

type RoutineList = { mode: 'managed' | 'replay' | 'external'; tasks: Routine[]; channels?: RoutineChannel[] }

export type DraftAnswer = {
  draftId?: string
  draft?: Omit<RoutineDraft, 'time_zone' | 'check'> & { timeZone: string; check?: Routine['check'] }
  question?: string
  created?: { id: string; name: string }
  error?: string
  reply?: string
}

/** The longest prompt the form takes. */
export const PROMPT_LIMIT = 8000

const here = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'

export function routineState({ enabled, frequency, runs, at }: Routine): CronState {
  if (enabled) return 'scheduled'
  // A one-time routine is over once it ran at its time. A run the owner
  // started before that doesn't end it.
  if (frequency !== 'once' || !runs.length || Date.parse(runs[0].startedAt) < Date.parse(at)) return 'paused'
  return runs[0].status === 'success' ? 'completed' : 'error'
}

/** The schedule as the owner may type it, with its zone when that isn't theirs. */
export function scheduleLabel({ frequency, schedule, timeZone }: Routine, zone = here()) {
  const own = timeZone || 'UTC'
  return (frequency === 'once' ? 'once at ' + schedule.replace('T', ' ') : schedule) +
    (own !== zone && !schedule.startsWith('every') ? ' ' + own : '')
}

/** How much a routine wakes the agent for nothing: more than four times a day
 * is `some`, more than hourly is `lots`. A check would do that for free. */
export function waste({ enabled, check, week }: Routine): 'some' | 'lots' | undefined {
  if (!enabled || check || !week?.woke) return
  const silent = 1 - week.found / week.woke, daily = week.woke / 7
  return daily > 24 && silent >= 0.95 ? 'lots' : daily > 4 && silent >= 0.8 ? 'some' : undefined
}

export function cronJob(task: Routine): CronJob {
  const { id, name, prompt, frequency, schedule, timeZone, check, enabled, nextRun, running, runs: [last], total } = task
  return {
    id, name, prompt, enabled, running, state: routineState(task), model: last?.model, time_zone: timeZone || 'UTC',
    schedule: frequency === 'once' ? { kind: 'once', run_at: schedule } : schedule.startsWith('every') ? { kind: 'interval', display: schedule } : { kind: 'cron', expr: schedule },
    schedule_display: scheduleLabel(task),
    no_agent: check?.kind === 'script_only', script: check && check.kind !== 'monitor_url' ? check.target : null, monitor_url: check?.kind === 'monitor_url' ? check.target : null,
    next_run_at: enabled ? nextRun : null, repeat: total ? { times: null, completed: total } : undefined,
    last_run_at: last?.startedAt, last_status: last && (last.status === 'failed' ? 'error' : 'ok'), last_error: last?.status === 'failed' ? last.output : null,
    last_note: last?.status === 'missed' ? last.output || 'Azaris was off or your computer was asleep at this time.' : undefined,
  }
}

const outcome = ({ status, outcome }: Run): RoutineRunOutcome | undefined => status === 'success' ? outcome : status

export function cronUsage(task: Routine): CronUsageJob {
  const { id, enabled, runs, week } = task, last = runs[0], woke = runs.find(r => r.chatId), wasted = waste(task)
  return {
    id, enabled, runs: week?.runs, ai_runs: week?.woke ?? 0, found: week?.found ?? 0, found_nothing: week ? week.woke - week.found : 0,
    ai_runs_per_day: (week?.woke ?? 0) / 7, tokens: week?.tokens ?? 0, wasteful: !!wasted, warning: wasted === 'lots' ? 'wasteful' : undefined,
    last_run: last && { at: last.startedAt, outcome: outcome(last), session_id: last.chatId },
    last_session: woke && { id: woke.chatId!, at: woke.startedAt, outcome: outcome(woke) },
  }
}

// One answer of the server holds everything the page asks for in three
// questions.
const crons = ({ mode, tasks }: RoutineList): CronsResponse => mode === 'external' ? { available: false, reason: 'external' } : { available: true, jobs: tasks.map(cronJob) }
const usage = ({ tasks }: RoutineList): CronUsageResponse => ({ available: true, window_days: 7, jobs: tasks.map(cronUsage), make_free: true })
const deliveries = ({ tasks, channels = [] }: RoutineList): RoutinesResponse => ({
  enabled: true, channels,
  routines: Object.fromEntries(tasks.map(({ id, noUpdates, delivery, runs }) =>
    [id, { job_id: id, azaris: !noUpdates, external: delivery ?? '', last_delivery_error: runs[0]?.deliveryError }])),
})

const asked = new Map<string, Promise<RoutineList>>()
/** What is asked at the same moment shares one request. */
function read(agent: string) {
  let list = asked.get(agent)
  if (!list) {
    asked.set(agent, list = get<RoutineList>('/api/schedules', { agent }))
    setTimeout(() => asked.delete(agent))
  }
  return list
}
export const loadRoutines = async (agent: string) => crons(await read(agent))
export const loadRoutineUsage = async (agent: string) => usage(await read(agent))
export const loadRoutineDeliveries = async (agent: string) => deliveries(await read(agent))

async function change(agent: string, body: Record<string, unknown>) {
  const list = await post<RoutineList>('/api/schedules', body, { agent })
  queryClient.setQueryData(queryKeys.crons(agent), crons(list))
  queryClient.setQueryData(queryKeys.cronUsage(agent), usage(list))
  queryClient.setQueryData(queryKeys.routines(agent), deliveries(list))
}

const legs = ({ azaris, external }: DeliveryLegs) => ({ noUpdates: !azaris, delivery: external })

export const actOnRoutine = (agent: string, id: string, action: 'run' | 'pause' | 'resume' | 'delete') => change(agent, { action, id })

/** `schedule` is left out when it stays the same: sent again, it would move
 * the next run. */
export const updateRoutine = (agent: string, { id, time_zone }: CronJob, { schedule, ...fields }: { name: string; prompt: string; schedule?: string }, delivery?: DeliveryLegs) =>
  change(agent, { action: 'update', id, ...fields, ...(schedule !== undefined && { schedule, timeZone: time_zone }), ...(delivery && legs(delivery)) })

/** Ask the agent for a routine from the owner's words, or for a change to the
 * draft `draftId` names. */
export async function draftRoutine(agent: string, text: string, draftId?: string): Promise<RoutineDraftResult> {
  const { draftId: draft_id, draft, ...rest } = await post<DraftAnswer>('/api/routines/draft', { text, draftId, timeZone: here() }, { agent })
  if (!draft) return { ...rest, draft_id }
  const { timeZone, ...fields } = draft
  return { ...rest, draft_id, draft: { ...fields, time_zone: timeZone } }
}

/** Create exactly the routine the draft shows. */
export async function createDraftedRoutine(agent: string, { name, prompt, schedule, time_zone, check }: RoutineDraft, delivery?: DeliveryLegs) {
  await change(agent, { action: 'create', name, prompt, schedule, timeZone: time_zone, ...(check && { check }), ...(delivery && legs(delivery)) })
  return { first_run: !!check }
}
