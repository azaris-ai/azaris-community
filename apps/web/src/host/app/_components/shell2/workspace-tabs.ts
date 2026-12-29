import { useMemo } from 'react'
import { Radio, type LucideIcon } from 'lucide-react'
import type { TopBarPageId } from '@/lib/top-bar'
import { agentPages } from '../../../../app/pages'
import { useVoice } from '../../../../app/voice/voice'

export interface WorkspacePage { id: TopBarPageId; label: string; icon: LucideIcon; href: string }

const all = agentPages.map(({ id, label, icon, path }): WorkspacePage => ({ id: id as TopBarPageId, label, icon, href: path }))
const silent = all.filter(page => page.id !== 'speak')

/** The agent's pages. Speak is there where this workspace has voice. */
export const useWorkspacePages = () => useVoice()?.available ? all : silent

/** Ways to talk is a window, so it has no address. */
export const CHANNELS_HREF = '#channels'

/** On a phone, Ways to talk sits among the pages instead of the header. */
export function usePhonePages() {
  const pages = useWorkspacePages()
  return useMemo((): WorkspacePage[] => [...pages, { id: 'channels', label: 'Ways to talk', icon: Radio, href: CHANNELS_HREF }], [pages])
}

export const isTabActive = ({ href }: WorkspacePage, pathname: string) => pathname === href || pathname.startsWith(href + '/')
