import { useEffect, useState } from 'react'
import type { MacBridge, MacView } from '@/lib/mac-view'

// What the Azaris app adds to its own window (apps/desktop/workspace-preload.cjs).
// Absent in a browser.

export type DesktopUpdate = { kind: 'none' } | { kind: 'downloading'; version: string; percent: number | null } | { kind: 'ready'; version: string }

/** Which updates this copy of the app gets. */
export interface UpdateChannel { version: string; nightly: boolean }

/** The owner hasn't turned it on. `restart`: it failed to start, and tries again when the app opens.
 * `connecting`: it's on, but the app isn't connected to this workspace now. */
export interface MacOff { off: true; reason?: 'restart' | 'connecting' }

/** What Azaris Cloud costs today, such as $97 a month. */
export interface CloudOffer { price: string; period: 'month' | 'year'; trialDays: number | null }

export interface Desktop {
  updates: {
    get(): Promise<DesktopUpdate>
    onChange(callback: (update: DesktopUpdate) => void): () => void
    /** Restarts into the update. False when a page kept its changes. */
    install(): Promise<boolean>
    /** Null in a build without updates. An older app has none of these three. */
    channel?(): Promise<UpdateChannel | null>
    onChannel?(callback: (channel: UpdateChannel | null) => void): () => void
    /** Turning it on asks in a native dialog. Answers with what is so afterwards. */
    setNightly?(on: boolean): Promise<UpdateChannel | null>
  }
  /** Azaris Cloud, in this window. An older app has none of it. */
  cloud?: {
    /** Whether the owner is signed in there, or on the way. */
    known(): Promise<boolean>
    /** Read from azaris.ai now. Null when it can't be. */
    offer(): Promise<CloudOffer | null>
    open(intent: 'signin' | 'signup'): Promise<void>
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

/** Null in a browser, and in an app that gets no updates. */
export function useUpdateChannel() {
  const [channel, setChannel] = useState<UpdateChannel | null>(null)
  useEffect(() => {
    const updates = desktop()?.updates
    if (!updates?.channel || !updates.onChannel) return
    let current = true
    const off = updates.onChannel(setChannel)
    updates.channel().then(now => { if (current) setChannel(now) }).catch(() => {})
    return () => { current = false; off() }
  }, [])
  return channel
}

/** The number on the app's Dock icon. */
export const useDockCount = (n: number) => useEffect(() => {
  desktop()?.notifications.setBadge(n).catch(() => {})
}, [n])
