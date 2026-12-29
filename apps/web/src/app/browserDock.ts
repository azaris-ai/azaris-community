import { useSyncExternalStore } from 'react'

// Whose browser is open beside the page. Each agent has its own.

let open: ReadonlySet<string> = new Set()
const listeners = new Set<() => void>()

export function showBrowser(agent: string, show = true) {
  if (open.has(agent) === show) return
  const next = new Set(open)
  if (show) next.add(agent); else next.delete(agent)
  open = next
  listeners.forEach(update => update())
}

export const useBrowserShown = (agent: string) =>
  useSyncExternalStore(update => { listeners.add(update); return () => { listeners.delete(update) } }, () => open.has(agent))
