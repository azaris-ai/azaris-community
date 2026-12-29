import type { ReactNode } from 'react'
import type { ChatSessionSummary } from '@/lib/types'

// What an account with a plan and a team adds to the sidebar, the bar over a
// page and the phone's lists. There is none of it here.

/** On the "+" for a new agent: how many of the plan's agents are in use. */
export const AgentLimitBadge = (): ReactNode => null
/** In the bar: how long a trial has left. */
export const PlanBadge = (_: { phone?: boolean }): ReactNode => null
/** At the foot of the chats beside the faces, whose own foot is only icons. */
export const ChatsNotice = (): ReactNode => null
/** Beside a conversation's name. */
export const SessionBadge = (_: { session: ChatSessionSummary }): ReactNode => null

export interface ChatFilter {
  list: ChatSessionSummary[]
  /** Picks whose conversations are listed. */
  picker: ReactNode
  /** What to say when the pick leaves none. */
  none: string | null
}
/** The conversations to list, the open one always among them. */
export const useChatFilter = (sessions: ChatSessionSummary[], _openKey: string): ChatFilter => ({ list: sessions, picker: null, none: null })

/** Who wrote a conversation's newest message, when it wasn't the agent. */
export const useSenderName = () => you
const you = (_: ChatSessionSummary) => 'You'
