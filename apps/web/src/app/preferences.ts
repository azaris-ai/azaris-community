import { useSyncExternalStore } from 'react'

// Choices that belong to this browser: notifications, suggested replies, how
// Speak and dictation behave, and the sidebar layout. Sections and pins belong to the workspace (workspacePrefs.ts).

type Preference = 'notifications' | 'suggestions' | 'thinking-sound' | 'agent-colors' | 'tidy-dictation'
export type SidebarLayout = 'columns' | 'rail' | 'tree'

const prefix = 'azaris.community.'
const changed = 'azaris:preferences'

function subscribe(update: () => void) {
  window.addEventListener(changed, update)
  window.addEventListener('storage', update)
  return () => {
    window.removeEventListener(changed, update)
    window.removeEventListener('storage', update)
  }
}

function read(key: string) {
  try { return localStorage.getItem(prefix + key) } catch { return null }
}

function write(key: string, value: string) {
  try {
    localStorage.setItem(prefix + key, value)
    window.dispatchEvent(new Event(changed))
    return true
  } catch { return false }
}

export const enabled = (key: Preference, fallback = false) => {
  const saved = read(key)
  return saved === null ? fallback : saved === 'on'
}
export const chosen = (key: Preference) => read(key) !== null
export const setEnabled = (key: Preference, value: boolean) => write(key, value ? 'on' : 'off')
export const usePreference = (key: Preference, fallback = false) =>
  useSyncExternalStore(subscribe, () => enabled(key, fallback), () => fallback)

/** How long Speak waits before it answers. */
export const speakWaits = [
  { value: 'auto', label: 'As soon as I stop speaking (recommended)' },
  { value: '1000', label: '1 second' },
  { value: '2000', label: '2 seconds' },
  { value: '3000', label: '3 seconds' },
  { value: '5000', label: '5 seconds' },
  { value: 'manual', label: 'Until I click Finished speaking' },
]
export const speakWait = () => speakWaits.find(w => w.value === read('speak-wait'))?.value ?? 'auto'
export const setSpeakWait = (value: string) => write('speak-wait', value)
export const useSpeakWait = () => useSyncExternalStore(subscribe, speakWait, () => 'auto')

/** Two columns unless this browser picked another. Earlier releases only had
 * a switch for the faces column. */
export function sidebarLayout(): SidebarLayout {
  const saved = read('layout')
  if (saved === 'columns' || saved === 'rail' || saved === 'tree') return saved
  return read('rail') === 'on' ? 'rail' : 'columns'
}
export const setSidebarLayout = (layout: SidebarLayout) => write('layout', layout)
export const useSidebarLayout = () => useSyncExternalStore(subscribe, sidebarLayout, () => 'columns' as const)
