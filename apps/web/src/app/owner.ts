import { useEffect, useSyncExternalStore } from 'react'
import { get, post } from '../api/client'
import { useStore } from './store'

// What every agent knows about its owner: what to call them, and which time
// zone they live in. The browser reports its zone, until the owner picks one.

export type Owner = { name: string; timeZone: string; zoneChosen?: boolean }

let owner: Owner | undefined
const listeners = new Set<() => void>()
function show(next: Owner) {
  owner = next
  listeners.forEach(update => update())
  return next
}

export const browserZone = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || '' } catch { return '' } }

/** Save the name or a time zone the owner picked. */
export async function saveOwner(change: Partial<Pick<Owner, 'name' | 'timeZone'>>) {
  return show(await post<Owner>('/api/owner', change))
}

/** Forget the zone the owner picked and go by their browsers again. */
export async function followBrowsers() {
  return show(await post<Owner>('/api/owner', { timeZone: browserZone(), captured: true, zoneChosen: false }))
}

/** Read what the agents know, and tell them where this browser is. */
export async function captureZone() {
  const now = await get<Owner>('/api/owner')
  const zone = browserZone()
  return show(!now.zoneChosen && zone && zone !== now.timeZone ? await post<Owner>('/api/owner', { timeZone: zone, captured: true }) : now)
}

export const ownerNow = () => owner

/** Undefined until the server has answered, and where no agent is run here. */
export const useOwner = () => useSyncExternalStore(update => { listeners.add(update); return () => { listeners.delete(update) } }, () => owner)

/** A laptop that travelled is noticed when someone comes back to the app. */
export function useOwnerZone() {
  const managed = useStore(s => s.mode === 'managed')
  useEffect(() => {
    if (!managed) return
    const capture = () => { void captureZone().catch(() => { /* Next time. */ }) }
    const back = () => { if (!document.hidden && owner && !owner.zoneChosen && owner.timeZone !== browserZone()) capture() }
    capture()
    document.addEventListener('visibilitychange', back)
    return () => document.removeEventListener('visibilitychange', back)
  }, [managed])
}

export function resetOwnerForTests() { owner = undefined }
