import { useEffect, useState } from 'react'
import type { MacBridge, MacView } from '@/lib/mac-view'

// What the Azaris app adds to its own window (apps/desktop/workspace-preload.cjs).
// Absent in a browser.

export type DesktopUpdate = { kind: 'none' } | { kind: 'downloading'; version: string; percent: number | null } | { kind: 'ready'; version: string }

/** The owner hasn't turned it on. `restart`: it failed to start, and tries again when the app opens.
 * `connecting`: it's on, but the app isn't connected to this workspace now. */
export interface MacOff { off: true; reason?: 'restart' | 'connecting' }

export interface Desktop {
  updates: {
    get(): Promise<DesktopUpdate>
    onChange(callback: (update: DesktopUpdate) => void): () => void
    /** Restarts into the update. False when a page kept its changes. */
    install(): Promise<boolean>
  }
  /** Opens this workspace in the default browser, signed in. An older app has no such button. */
  openInBrowser?(): Promise<void>
  notifications: {
    show(note: { title: string; body: string; tag: string }): Promise<boolean>
    onClick(callback: (tag: string) => void): () => void
    setBadge(count: number): Promise<void>
  }
  /** What agents may use on this Mac: on a Mac, on the Live workspace's page. */
  mac?: Pick<MacBridge['mac'], 'update' | 'addFolder' | 'removeFolder' | 'revokeRule' | 'setAutoSend' | 'activity' | 'openPermission' | 'reimportChrome' | 'addChromeExtension'> & {
    get(): Promise<MacView | MacOff>
    /** Asks in a native dialog, and answers with what is so afterwards. */
    turnOn(): Promise<MacView | MacOff>
    onChange(callback: (view: MacView | MacOff) => void): () => void
  }
}

declare global {
  interface Window { azarisDesktop?: Desktop }
}

export const desktop = () => window.azarisDesktop

export function useDesktopUpdate() {
  const [update, setUpdate] = useState<DesktopUpdate>({ kind: 'none' })
  useEffect(() => {
    const updates = desktop()?.updates
    if (!updates) return
    let current = true
    const off = updates.onChange(setUpdate)
    updates.get().then(now => { if (current) setUpdate(now) }).catch(() => {})
    return () => { current = false; off() }
  }, [])
  return update
}

/** The number on the app's Dock icon. */
export const useDockCount = (n: number) => useEffect(() => {
  desktop()?.notifications.setBadge(n).catch(() => {})
}, [n])
