import { useEffect, useSyncExternalStore } from 'react'
import { get, post } from '../api/client'

// The owner's Azaris account, which is optional (services/local/account.go).
// Signing in goes on in the browser, so this looks again until it is done.

export type Account = { available: boolean; email?: string; url?: string }

let account: Account | undefined
let timer: ReturnType<typeof setTimeout> | undefined
const listeners = new Set<() => void>()
function show(next: Account) {
  account = next
  listeners.forEach(update => update())
}

/** Starts a sign-in. Returns its address, for a browser that opened no tab. */
export async function signIn() {
  const next = await post<Account>('/api/account', { action: 'signin' })
  show(next)
  look(Date.now() + 10 * 60_000, next.email)
  return next.url!
}

export async function signOut() {
  clearTimeout(timer)
  show(await post<Account>('/api/account', { action: 'signout' }))
}

function look(until: number, before?: string) {
  clearTimeout(timer)
  if (Date.now() > until) return
  timer = setTimeout(async () => {
    const now = await get<Account>('/api/account').catch(() => undefined)
    if (now && now.email !== before) return show(now)
    look(until, before)
  }, 1500)
}

/** Undefined until the server has answered. */
export function useAccount() {
  useEffect(() => { if (!account) get<Account>('/api/account').then(show, () => { /* Nothing to offer, then. */ }) }, [])
  return useSyncExternalStore(update => { listeners.add(update); return () => { listeners.delete(update) } }, () => account)
}

export function resetAccountForTests() { account = undefined; clearTimeout(timer) }
