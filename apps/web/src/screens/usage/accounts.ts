import { useCallback, useEffect, useRef, useState } from 'react'
import type { UsagePlan } from '@/lib/usage-plans'
import { get } from '../../api/client'
import { toast, toastError } from '../../ui'
import { spendReset } from '../settings/connection'

// The plans this account is signed in to, and how much of each is left. Every
// agent uses the same sign-ins.

const path = '/api/subscriptions/limits'
/** A younger reading is not asked for again. Next to the chat, where nobody asked, it can be older. */
const fresh = 60_000, freshInChat = 5 * 60_000

// Going to another chat shows the last readings at once.
let last: UsagePlan[] | undefined
const tried = new Map<string, number>()

/** Reads all plans when it starts. With `only` it waits for `refresh`, which then keeps that one current, or all with `refresh(true)`. */
export function useAccounts(on: boolean, only?: string) {
  const [accounts, setAccounts] = useState(on ? last : undefined)
  const [loading, setLoading] = useState(false)
  const turn = useRef<AbortController>(undefined)
  const refresh = useCallback(async (all = !only) => {
    turn.current?.abort()
    if (!on) return setAccounts([])
    const { signal } = turn.current = new AbortController()
    const show = (next: (now: UsagePlan[]) => UsagePlan[]) => { if (!signal.aborted) setAccounts(now => last = next(now ?? [])) }
    const change = (provider: string, next: Partial<UsagePlan>) => show(now => now.map(a => a.provider === provider ? { ...a, ...next } : a))
    setLoading(true)
    try {
      const { plans } = await get<{ plans: UsagePlan[] }>(path, { signal })
      const old = plans.filter(a => !a.unknown && !a.expired && (all ? Date.now() - a.usage.checked > fresh
        : a.provider === only && Date.now() - Math.max(a.usage.checked, tried.get(only) ?? 0) > freshInChat))
      show(() => plans.map(a => ({ ...a, reading: old.includes(a) })))
      if (!signal.aborted) await Promise.all(old.map(async ({ provider }) => {
        tried.set(provider, Date.now())
        try { change(provider, { ...await get<UsagePlan>(path + '?read=' + provider, { signal }), reading: false }) } catch { change(provider, { reading: false }) }
      }))
    } catch { show(now => now) /* It runs on something else, or is away for a moment. */ }
    if (!signal.aborted) setLoading(false)
  }, [on, only])
  useEffect(() => { if (!only) void refresh() }, [only, refresh])
  useEffect(() => () => turn.current?.abort(), [])
  const redeem = async () => {
    try {
      await spendReset()
      toast({ title: 'Usage reset redeemed' })
    } catch (error) { toastError('Could not use a reset', error) }
    await refresh(true)
  }
  return { accounts, loading, refresh, redeem }
}
