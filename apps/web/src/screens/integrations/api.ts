import { useCallback, useEffect, useState } from 'react'
import { ApiError, get, post } from '../../api/client'
import { onLive } from '../../app/store'
import type { Agent } from '../../api/types'

// What /api/apps says and takes. A key never comes back: `saved` names the
// ones that are stored.

/** Who may use a connection. Without one, everybody may. */
export type Access = { later: boolean; agents: Record<string, boolean> }

export type Toolkit = { id: string; connected: boolean; allow: boolean; access?: Access; switch: string; what: string }

export type Account = {
  id: string; app: string; label?: string; values?: Record<string, string>; saved?: string[]; signedIn?: boolean
  allow?: boolean; access?: Access; checked?: number; problem?: string; reconnect?: boolean; tools: number
  always?: { agent: string; tool: string; name: string }[]
  toolkits?: Toolkit[]
}

export type AppAgent = Pick<Agent, 'id' | 'name' | 'color'>

export type AppsState = {
  available: boolean; reason?: string; accounts: Account[]; relink?: { id: string; name: string }[]; agents: AppAgent[]
}

export type AppField = {
  key: string; label: string; placeholder?: string; help?: string; secret?: boolean; multiline?: boolean
  optional?: boolean; advanced?: boolean; checkbox?: boolean; options?: string[]; optionLabels?: string[]; optionHelp?: string[]
  /** Ticked for a new account. */
  on?: boolean; helpOff?: string
  /** other_field=value: only then does it apply. */
  when?: string
}

export type AppSpec = {
  id: string; name: string; kind: 'key' | 'oauth' | 'device' | 'custom' | 'email' | 'composio'
  about?: string; how?: string[]; steps?: string[]; scopes?: string[]; link?: { label: string; url: string }; fields?: AppField[]
  max: number; noun?: string; example?: string; more?: string; label?: string
  switch?: { label: string; on: string; off: string }
  ownApp?: boolean; return?: string
}

export type MoreApp = { id: string; name: string; category: string; toolkit?: string; about?: string; words?: string }
export type Catalog = { apps: Record<string, AppSpec>; more: MoreApp[] }

export type SignIn = { url: string; redirect: string; manual?: boolean; state: string }
export type Device = { state: string; code: string; url: string; every: number }
export type Answer = { state: AppsState; account?: string; signIn?: SignIn; device?: Device; waiting?: boolean; connected?: boolean; url?: string }

/** Makes one change. Fails with the server's own words. */
export type Act = (change: { action: string } & Record<string, unknown>) => Promise<Answer>

export const reason = (error: unknown) => error instanceof Error ? error.message : 'Something went wrong. Try again.'

export function useApps() {
  const [state, setState] = useState<AppsState>()
  const [catalog, setCatalog] = useState<Catalog>()
  const [error, setError] = useState('')
  const load = useCallback(async () => {
    try { setState(await get<AppsState>('/api/apps')); setError('') }
    catch (e) { setError(reason(e)) }
  }, [])
  useEffect(() => {
    let gone = false
    const origin = encodeURIComponent(window.location.origin)
    get<Catalog>('/api/apps/catalog?origin=' + origin).then(c => { if (!gone) setCatalog(c) }, e => { if (!gone) setError(reason(e)) })
    void load()
    const stop = onLive(event => { if (event.type === 'apps') void load() })
    return () => { gone = true; stop() }
  }, [load])
  const act = useCallback<Act>(async change => {
    try {
      const answer = await post<Answer>('/api/apps', change)
      setState(answer.state)
      return answer
    } catch (e) {
      if (e instanceof ApiError && e.body?.state) setState(e.body.state as AppsState)
      throw e
    }
  }, [])
  return { state, catalog, error, act, load }
}

export const allowed = (access: Access | undefined, agent: string) => !access || (access.agents[agent] ?? access.later)

export const isOpen = (access: Access | undefined, agents: AppAgent[]) => !access || (access.later && agents.every(a => allowed(access, a.id)))

/** An account's name, never its id. */
export function accountName(account: Account, spec: AppSpec) {
  const { values = {} } = account
  const own = account.label || values.host || (spec.label && values[spec.label])
  return own || (spec.noun ?? 'account').replace(/^./, c => c.toUpperCase()) + ' ' + (/_(\d+)$/.exec(account.id)?.[1] ?? 1)
}
