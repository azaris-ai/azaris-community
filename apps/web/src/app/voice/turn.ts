// One thing at a time speaks or listens in a window.

let stopNow: (() => void) | undefined

export function takeTurn(stop: () => void) {
  const before = stopNow
  stopNow = stop
  if (before !== stop) before?.()
}
export function leaveTurn(stop: () => void) {
  if (stopNow === stop) stopNow = undefined
}
