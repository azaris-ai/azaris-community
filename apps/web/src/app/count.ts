import { useEffect, useSyncExternalStore } from 'react'
import { get, post } from '../api/client'

// The one message a day that says this workspace is in use (services/local/count.go).
// Nothing is sent before a page has shown that it exists.

export type Count = { available: boolean; on: boolean; shown: boolean; never: boolean }

let count: Count | undefined
const listeners = new Set<() => void>()
function show(next: Count) {
  count = next
  listeners.forEach(update => update())
}

export async function turnCount(on: boolean) { show(await post<Count>('/api/count', { on, shown: true })) }
export async function countShown() { show(await post<Count>('/api/count', { shown: true })) }

/** Undefined until the server has answered. */
export function useCount() {
  useEffect(() => { if (!count) get<Count>('/api/count').then(show, () => { /* Nothing to say, then. */ }) }, [])
  return useSyncExternalStore(update => { listeners.add(update); return () => { listeners.delete(update) } }, () => count)
}

export function resetCountForTests() { count = undefined }
