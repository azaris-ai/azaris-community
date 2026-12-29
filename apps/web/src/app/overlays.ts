import { useSyncExternalStore } from 'react'
import type { ConnectorView } from '../connectorLinks'

// The windows that open over the frame. Any screen can open one.

export type Overlay =
  | { kind: 'create-agent' }
  | { kind: 'delete-agent'; agent: string }
  | ConnectorView

let shown: Overlay | undefined
const listeners = new Set<() => void>()

export function openOverlay(next?: Overlay) {
  shown = next
  listeners.forEach(update => update())
}
export const closeOverlay = () => openOverlay()

export const useOverlay = () =>
  useSyncExternalStore(update => { listeners.add(update); return () => { listeners.delete(update) } }, () => shown)
