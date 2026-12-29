import { groupBySection, orderVisibleAgents } from '@/app/_components/shell2/agent-groups'
import { DEFAULT_PINNED } from '@/lib/top-bar'
import { useSyncExternalStore } from 'react'
import { ApiError, get, post } from '../api/client'
import type { PageId } from './pages'
import { onLive } from './store'
import { alone } from './tabs'

// How the sidebar is grouped and which pages sit on the top bar. The server
// keeps them, so every browser agrees. This browser keeps a copy to draw the
// first paint from, beside the server's copy as it last saw it: what differs
// is what the server still has to hear. Only that is put into the server's
// newest copy, so nothing another tab or device did is lost.

export type Section = { id: string; name: string; collapsed?: boolean }
export type WorkspacePrefs = {
  sections: Section[]
  /** Agent to section. An entry for a section that is gone means no section. */
  assignments: Record<string, string>
  /** Agents in the order they were dragged into. The rest follow. */
  order: string[]
  /** Only the pages moved away from their usual side. */
  topBar: Partial<Record<PageId, boolean>>
  /** Models kept at hand in every chat's model list. */
  favorites: string[]
}

const key = 'azaris.community.workspace.v1'
const baseKey = key + '.server'
const oldTopBar = 'azaris.community.topBar.v1'
const oldFavorites = 'azaris.community.favorite-models'
const empty: WorkspacePrefs = { sections: [], assignments: {}, order: [], topBar: {}, favorites: [] }

/** Read anything into a valid shape: a bad entry is dropped, not the rest. */
export function normalize(raw: unknown): WorkspacePrefs {
  const from = (raw ?? {}) as Partial<Record<keyof WorkspacePrefs, unknown>>
  const record = (value: unknown) => value && typeof value === 'object' && !Array.isArray(value) ? Object.entries(value) : []
  const texts = (value: unknown) => (Array.isArray(value) ? value : []).filter((id): id is string => typeof id === 'string')
  const seen = new Set<string>()
  return {
    sections: (Array.isArray(from.sections) ? from.sections : []).flatMap(s => {
      if (typeof s?.id !== 'string' || typeof s.name !== 'string' || !s.name.trim() || seen.has(s.id)) return []
      seen.add(s.id)
      return [{ id: s.id, name: s.name.slice(0, 60), ...(s.collapsed === true && { collapsed: true }) }]
    }),
    assignments: Object.fromEntries(record(from.assignments).filter(([, v]) => typeof v === 'string')),
    order: texts(from.order),
    topBar: Object.fromEntries(record(from.topBar).filter(([, v]) => typeof v === 'boolean')),
    favorites: [...new Set(texts(from.favorites))],
  }
}

/** Earlier releases saved the names of the pages on the bar. */
function fromOldTopBar(): WorkspacePrefs['topBar'] {
  try {
    const names = JSON.parse(localStorage.getItem(oldTopBar) ?? 'null')
    if (!Array.isArray(names)) return {}
    return Object.fromEntries(['Documents', 'Routine', 'Memories', 'Files'].filter(name => !names.includes(name))
      .map(name => [name.toLowerCase(), false]))
  } catch { return {} }
}

/** Earlier releases kept favorite models in the browser. */
function fromOldFavorites() {
  try { return normalize({ favorites: JSON.parse(localStorage.getItem(oldFavorites) ?? '[]') }).favorites } catch { return [] }
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

/** What changed from `base` to `mine`, done to `theirs`. */
export function mergePrefs(base: WorkspacePrefs, mine: WorkspacePrefs, theirs: WorkspacePrefs): WorkspacePrefs {
  function record<T>(base: Record<string, T>, mine: Record<string, T>, theirs: Record<string, T>) {
    const merged = { ...theirs }
    for (const id of Object.keys({ ...base, ...mine })) if (base[id] !== mine[id]) {
      if (id in mine) merged[id] = mine[id]
      else delete merged[id]
    }
    return merged
  }
  const byId = (prefs: WorkspacePrefs) => new Map(prefs.sections.map(s => [s.id, s]))
  const was = byId(base), now = byId(mine), there = byId(theirs)
  const sections = [
    ...theirs.sections.filter(s => now.has(s.id) || !was.has(s.id)).map(s => {
      const a = was.get(s.id), b = now.get(s.id)
      if (!b) return s
      const { collapsed } = a?.collapsed === b.collapsed ? s : b
      return { id: s.id, name: a?.name === b.name ? s.name : b.name, ...(collapsed && { collapsed }) }
    }),
    ...mine.sections.filter(s => !was.has(s.id) && !there.has(s.id)),
  ]
  // The order is one choice. It follows whoever moved a section last.
  const unmoved = [...base.sections.filter(s => now.has(s.id)), ...mine.sections.filter(s => !was.has(s.id))]
  if (!same(unmoved.map(s => s.id), mine.sections.map(s => s.id))) {
    const place = [...now.keys()]
    const at = (s: Section) => now.has(s.id) ? place.indexOf(s.id) : place.length
    sections.sort((a, b) => at(a) - at(b))
  }
  return {
    sections, assignments: record(base.assignments, mine.assignments, theirs.assignments),
    order: same(base.order, mine.order) ? theirs.order : mine.order,
    topBar: record<boolean | undefined>(base.topBar, mine.topBar, theirs.topBar),
    favorites: [...theirs.favorites.filter(id => mine.favorites.includes(id) || !base.favorites.includes(id)),
      ...mine.favorites.filter(id => !base.favorites.includes(id) && !theirs.favorites.includes(id))],
  }
}

function saved(name: string) {
  try {
    const raw = localStorage.getItem(name)
    return raw ? normalize(JSON.parse(raw)) : undefined
  } catch { return undefined }
}
function firstCopy() {
  const mine = saved(key) ?? { ...empty, topBar: fromOldTopBar() }
  const old = fromOldFavorites()
  return old.length ? { ...mine, favorites: [...new Set([...mine.favorites, ...old])] } : mine
}

let state = firstCopy()
/** Missing until the server has answered once. */
let base = saved(baseKey)
const listeners = new Set<() => void>()

/** The tabs of this browser share one copy. */
function readShared() {
  state = saved(key) ?? state
  base = saved(baseKey) ?? base
}

function show(next: WorkspacePrefs) {
  state = next
  try {
    localStorage.setItem(key, JSON.stringify(state))
    if (base) localStorage.setItem(baseKey, JSON.stringify(base))
    localStorage.removeItem(oldFavorites) // they are in the copy above now
  } catch { /* This tab only. */ }
  listeners.forEach(update => update())
}

async function exchange() {
  readShared()
  const sent = state
  const options = () => ({ signal: AbortSignal.timeout(10_000) })
  let answer = await get<{ revision?: number }>('/api/preferences', options())
  let next: WorkspacePrefs
  for (let tries = 0; ; tries++) {
    const theirs = normalize(answer)
    // Pins from an earlier release move over once, and never over newer ones.
    const mine = base || !Object.keys(theirs.topBar).length ? sent : { ...sent, topBar: {} }
    next = mergePrefs(base ?? empty, mine, theirs)
    if (same(next, theirs)) break
    try {
      await post('/api/preferences', { ...next, revision: answer.revision ?? 0 }, options())
      break
    } catch (error) {
      const newer = error instanceof ApiError && error.status === 409 && error.body?.preferences
      // Another device was first. Its copy came back; put ours into that.
      if (newer && tries < 5) { answer = newer; continue }
      // Refused for good is not worth sending again. Anything else is.
      if (!(error instanceof ApiError) || (error.status !== 400 && error.status !== 413)) throw error
      break
    }
  }
  readShared()
  base = next
  show(mergePrefs(sent, state, next))
}

let saving: ReturnType<typeof setTimeout> | undefined
let turn = Promise.resolve()

/** Send what changed here and take what changed elsewhere. */
export function syncPrefs() {
  // What fails stays different from the server's copy, and goes next time.
  return turn = turn.then(() => alone('preferences', exchange)).catch(() => {})
}

export function editPrefs(change: (prefs: WorkspacePrefs) => WorkspacePrefs) {
  readShared()
  show(change(state))
  clearTimeout(saving)
  saving = setTimeout(syncPrefs, 400)
}

/** Sync now, when another window changed something, and when someone comes
 * back from another tab or device. */
export function startPrefs() {
  onLive(event => { if (event.type === 'preferences') void syncPrefs() })
  let read = Date.now()
  window.addEventListener('focus', () => {
    if (Date.now() - read < 5000) return
    read = Date.now()
    void syncPrefs()
  })
  window.addEventListener('storage', e => {
    if (e.key !== key) return
    readShared()
    listeners.forEach(update => update())
  })
  return syncPrefs()
}

export const getPrefs = () => state
export const useWorkspacePrefs = () =>
  useSyncExternalStore(update => { listeners.add(update); return () => { listeners.delete(update) } }, getPrefs)

export function resetPrefsForTests() {
  clearTimeout(saving)
  state = firstCopy()
  base = saved(baseKey)
}

// Favorite models

export const toggleFavorite = (id: string) => editPrefs(p => ({
  ...p, favorites: p.favorites.includes(id) ? p.favorites.filter(f => f !== id) : [...p.favorites, id],
}))

// Sections

export function createSection(agent?: string) {
  const id = crypto.randomUUID()
  editPrefs(p => ({
    ...p, sections: [...p.sections, { id, name: 'New section' }],
    assignments: agent ? { ...p.assignments, [agent]: id } : p.assignments,
  }))
  return id
}

export function renameSection(id: string, raw: string) {
  const name = raw.trim().slice(0, 60)
  if (name) editPrefs(p => ({ ...p, sections: p.sections.map(s => s.id === id ? { ...s, name } : s) }))
}

export const toggleSection = (id: string) =>
  editPrefs(p => ({ ...p, sections: p.sections.map(s => s.id === id ? { ...s, collapsed: !s.collapsed } : s) }))

/** Its agents go back to having no section. */
export const deleteSection = (id: string) => editPrefs(p => ({
  ...p, sections: p.sections.filter(s => s.id !== id),
  assignments: Object.fromEntries(Object.entries(p.assignments).filter(([, v]) => v !== id)),
}))

export const moveSection = (id: string, before: string | null) => editPrefs(p => {
  const moving = p.sections.find(s => s.id === id)
  const rest = p.sections.filter(s => s.id !== id)
  const at = before === null ? rest.length : rest.findIndex(s => s.id === before)
  return !moving || at < 0 ? p : { ...p, sections: [...rest.slice(0, at), moving, ...rest.slice(at)] }
})

const assign = (assignments: Record<string, string>, agent: string, section: string | null) => {
  const { [agent]: _, ...rest } = assignments
  return section ? { ...rest, [agent]: section } : rest
}

export const moveAgent = (agent: string, section: string | null, order?: string[]) =>
  editPrefs(p => ({ ...p, assignments: assign(p.assignments, agent, section), order: order ?? p.order }))

/** The agents as the sidebar lists them: section by section, then the rest. */
export function inSidebarOrder<A extends { id: string; name: string }>(agents: A[]) {
  const { sections, assignments, order } = state
  const ids = sections.map(s => s.id)
  const groups = groupBySection(orderVisibleAgents(agents, '', order), new Set(ids), assignments)
  return [...ids, null].flatMap(id => groups.get(id) ?? [])
}

// Top bar

/** Only what differs from the usual side is kept. */
export const setPinned = (id: PageId, on: boolean) => editPrefs(p => {
  const { [id]: _, ...rest } = p.topBar
  return { ...p, topBar: on === DEFAULT_PINNED.has(id) ? rest : { ...rest, [id]: on } }
})
