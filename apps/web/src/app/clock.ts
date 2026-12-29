import { useSyncExternalStore } from 'react'

let now = Date.now()
const listeners = new Set<() => void>()
let timer: ReturnType<typeof setInterval> | undefined

function subscribe(update: () => void) {
  listeners.add(update)
  timer ??= setInterval(() => { now = Date.now(); listeners.forEach(tell => tell()) }, 30_000)
  return () => {
    listeners.delete(update)
    if (!listeners.size) { clearInterval(timer); timer = undefined }
  }
}

/** Keeps “4m ago” true while it is on screen. */
export const useClock = () => { useSyncExternalStore(subscribe, () => now) }
