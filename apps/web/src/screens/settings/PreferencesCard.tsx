import { useState } from 'react'
import { PreferencesPanel } from '@/app/app/settings/preferences-panel'
import { notificationsOn, turnOnNotifications } from '../../app/notifications'
import { setEnabled, setSidebarLayout, setSpeakWait, speakWaits, usePreference, useSidebarLayout, useSpeakWait } from '../../app/preferences'
import { isElectronDesktop } from './CloudAccess'

/** Choices this browser keeps. The ones for voice show where there is any. */
export function PreferencesCard({ speaks }: { speaks: boolean }) {
  const layout = useSidebarLayout(), wait = useSpeakWait(), notifications = useNotifications()
  const replies = useToggle('suggestions', true), thinking = useToggle('thinking-sound', true), colors = useToggle('agent-colors'), tidy = useToggle('tidy-dictation')
  return <PreferencesPanel notifications={notifications} suggestedReplies={replies} sidebarLayout={{ value: layout, onChange: setSidebarLayout }}
    {...speaks && { speakWait: { value: wait, options: speakWaits, onChange: setSpeakWait }, thinkingSound: thinking, agentColors: colors, tidyDictation: tidy }}/>
}

function useToggle(key: Parameters<typeof usePreference>[0], fallback = false) {
  return { on: usePreference(key, fallback), onChange: (on: boolean) => { setEnabled(key, on) } }
}

function useNotifications() {
  usePreference('notifications')
  const [, answered] = useState(0)
  if (typeof Notification === 'undefined') return
  return {
    on: notificationsOn(), blocked: Notification.permission === 'denied',
    note: isElectronDesktop() ? 'Keep Azaris open to get them.' : 'Keep an Azaris tab open to get them.',
    onChange(next: boolean) {
      if (!next) setEnabled('notifications', false)
      // The browser's answer changes the row without a preference changing.
      else void turnOnNotifications().finally(() => answered(n => n + 1))
    },
  }
}
