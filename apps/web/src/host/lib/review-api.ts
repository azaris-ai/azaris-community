import type { ReviewDecideInput, ReviewItem, ReviewListStatus, ReviewRecipientCheck, ReviewSummary, ReviewWorkflow } from '@/lib/review'
import { isOpenItem } from '@/lib/review'
import { get, post } from '../../api/client'

// The Review page's requests, answered from the one list this server keeps.
// An agent sends its own drafts here, so every item goes out through it.

export type Draft = {
  id: string
  title: string
  kind: 'email' | 'message' | 'post' | 'other'
  to?: string
  /** Addresses that aren't on the conversation it answers. */
  newTo?: string[]
  /** What it answers. */
  original?: string
  draft: string
  /** Why the agent suggests it. */
  note?: string
  status: 'waiting' | 'approved' | 'changes' | 'declined' | 'sent' | 'failed' | 'withdrawn'
  feedback?: string
  result?: string
  /** The chat it came from. */
  chat?: string
  edited?: boolean
  at: number
  /** Also the version a decision is about. */
  changedAt: number
  /** Until then an approval can be undone. */
  sendAt?: number
}
type Drafts = { items: Draft[]; waiting: number }

const kinds = { email: 'Emails', message: 'Messages', post: 'Posts', other: 'Other' }
type Kind = keyof typeof kinds
const kindOf = ({ kind }: Draft): Kind => kind in kinds ? kind : 'other'
const iso = (at: number) => new Date(at).toISOString()

/** Each address on its own when all of them are ones, else what the agent wrote. */
function recipients({ to, newTo = [] }: Draft): ReviewRecipientCheck | undefined {
  if (!to) return
  const list = to.split(/[,;]/).map(part => part.trim()).filter(Boolean), added = newTo.map(a => a.toLowerCase())
  const each = list.every(part => part.includes('@')) ? list : [to]
  const isNew = (address: string) => added.some(a => address.toLowerCase().includes(a))
  return { recipients: each.map(address => ({ address, field: 'to', on_thread: !isNew(address) })), new: newTo }
}

export function reviewItem(agent: string, d: Draft): ReviewItem {
  const link = /^https?:\/\/\S+$/.test(d.result ?? '') ? d.result : undefined
  const status = d.status === 'waiting' ? 'pending' : d.status === 'changes' ? 'revising' : d.status === 'approved' ? d.sendAt ? 'queued' : 'sending'
    : d.status === 'sent' || d.status === 'failed' ? d.status : 'skipped'
  const action = status === 'skipped' ? 'skip' : status === 'revising' ? 'revise' : 'send'
  const changed = iso(d.changedAt)
  return {
    id: d.id, agent_id: agent, workflow_id: kindOf(d), workflow_name: kinds[kindOf(d)], external_key: d.id, title: d.title,
    sender_name: d.to ?? '', sender_ref: '', original_text: d.original ?? '', original_hash: '', context: [], summary: d.note ?? '',
    draft: d.draft, draft_version: d.changedAt, draft_edited: !!d.edited, action: { kind: 'agent_send', to: d.to }, recipients: recipients(d),
    status, session_key: d.chat, created_at: iso(d.at), updated_at: changed, decided_at: changed, sent_at: changed,
    ...(status !== 'pending' && { decision: {
      action, by: '', at: changed, version: d.changedAt, reason: status === 'skipped' ? d.feedback : undefined, instruction: d.feedback,
      via: d.status === 'withdrawn' ? 'agent' : undefined,
    } }),
    ...(status === 'pending' && { stale_reason: d.result }),
    ...(d.result && { result: status === 'failed' ? { error: d.result } : link ? { url: link } : { note: d.result } }),
  }
}

const drafts = async (agent: string) => (await get<Drafts>('/api/review', { agent })).items
const items = async (agent: string) => (await drafts(agent)).map(d => reviewItem(agent, d))
const done = (item: ReviewItem) => !isOpenItem(item)
const old = (item: ReviewItem) => Date.now() - Date.parse(item.updated_at) > 86_400_000

const picked = (list: ReviewItem[], id: string) => {
  const item = list.find(i => i.id === id)
  if (!item) throw Error('This is no longer there.')
  return item
}

/** What there is: only the kinds of drafts the agent has left. */
export async function listReviewWorkflows(agent: string): Promise<ReviewWorkflow[]> {
  const has = new Set((await drafts(agent)).map(kindOf))
  return (Object.keys(kinds) as Kind[]).filter(kind => has.has(kind)).map(kind => ({
    id: kind, agent_id: agent, name: kinds[kind], source_kind: '', source_ref: '', instructions: '', action_kind: 'agent_send', buttons: [],
    revise_presets: [], send_policy: 'review', schedule: '', status: 'active', created_at: '', updated_at: '',
  }))
}

export async function listReviewItems(agent: string, { status }: { status?: ReviewListStatus } = {}) {
  const list = await items(agent)
  if (status === 'open') return list.filter(isOpenItem)
  return status ? list.filter(i => done(i) && old(i) === (status === 'archived')) : list
}

export const getReviewItem = async (agent: string, id: string) => picked(await items(agent), id)

/** An item says itself who it goes to. */
export const getReviewRecipients = async (_agent: string, _id: string): Promise<ReviewRecipientCheck | null> => null

export async function getReviewSummary(agent: string): Promise<ReviewSummary> {
  const list = await items(agent), waits = list.filter(i => i.status === 'pending' || i.status === 'failed'), today = new Date().toDateString()
  return {
    pending: waits.length, done_today: list.filter(i => done(i) && new Date(i.updated_at).toDateString() === today).length,
    by_workflow: (Object.keys(kinds) as Kind[]).map(kind => ({ workflow_id: kind, name: kinds[kind], pending: waits.filter(i => i.workflow_id === kind).length })),
  }
}

const send = async (agent: string, id: string, decision: object) =>
  picked((await post<Drafts>('/api/review', { id, ...decision }, { agent })).items.map(d => reviewItem(agent, d)), id)

/** Approves exactly the text in the box, for the version the owner read. */
export const sendReviewItem = (agent: string, item: ReviewItem, draft: string, confirm?: string[]) =>
  send(agent, item.id, { action: 'approve', changedAt: item.draft_version, draft, ...(confirm?.length && { newTo: true }) })

export const decideReviewItem = (agent: string, id: string, { action, reason, instruction }: ReviewDecideInput) => send(agent, id,
  action === 'undo' ? { action } : action === 'revise' ? { action: 'changes', feedback: instruction ?? '' } : { action: 'decline', feedback: reason ?? '' })
