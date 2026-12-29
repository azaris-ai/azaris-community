import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { get } from '../api/client'
import type { LiveEvent } from '../api/types'
import { onLive } from '../app/store'

// How a page reads from the server.

const errorText = (error: unknown, other = 'Something went wrong. Try again.') =>
  error instanceof Error && error.message ? error.message : other

export type Read<T> = {
  data?: T
  /** Why the last read failed. What was read before stays. */
  error: string
  loading: boolean
  refresh: () => Promise<void>
}

/** Read an address of the agent: now, and when one of its events says that
 * something changed. */
export function useRead<T>(agent: string, path: string, { on = [] }: { on?: LiveEvent['type'][] } = {}): Read<T> {
  const [state, setState] = useState<{ data?: T; error: string; loading: boolean }>({ error: '', loading: true })
  const turn = useRef(0)
  const read = useCallback(async (quiet: boolean) => {
    const mine = ++turn.current
    if (!quiet) setState(s => ({ ...s, loading: true }))
    try {
      const data = await get<T>(path, { agent })
      if (mine === turn.current) setState({ data, error: '', loading: false })
    } catch (error) {
      if (mine === turn.current) setState(s => ({ ...s, error: errorText(error), loading: false }))
    }
  }, [agent, path])
  useLayoutEffect(() => {
    setState({ error: '', loading: true })
    void read(false)
    return () => { turn.current++ }
  }, [read])
  const kinds = on.join()
  useEffect(() => onLive(event => { if (event.agent === agent && kinds.split(',').includes(event.type)) void read(true) }), [agent, kinds, read])
  const refresh = useCallback(() => read(false), [read])
  return { ...state, refresh }
}
