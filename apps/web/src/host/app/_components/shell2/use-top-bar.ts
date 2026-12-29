import { useMemo } from 'react'
import type { TopBarPageId, TopBarState } from '@/lib/top-bar'
import { setPinned, useWorkspacePrefs } from '../../../../app/workspacePrefs'

/** Which pages the owner moved on or off the bar. */
export function useTopBar() {
  const { topBar } = useWorkspacePrefs()
  const state = useMemo((): TopBarState => ({ pages: topBar }), [topBar])
  return { state, setPinned: setPinned as (id: TopBarPageId, on: boolean) => void }
}
