import {
  Activity, BarChart3, Bell, BookOpen, Brain, CalendarClock, Cog, FileText, FolderTree, Inbox, MessageSquare, Mic,
  ScrollText, TerminalSquare, type LucideIcon,
} from 'lucide-react'

export type PageId = 'chat' | 'speak' | 'updates' | 'review' | 'documents' | 'routine' | 'memories' | 'files' | 'skills' |
  'activity' | 'terminal' | 'logs' | 'usage' | 'settings' | 'agent-settings' | 'channels'

export type PageInfo = { id: PageId; label: string; icon: LucideIcon; path: string }

/** The open agent's pages, in the order the top bar draws them. */
export const agentPages: readonly PageInfo[] = [
  { id: 'chat', label: 'Chat', icon: MessageSquare, path: '/app/chat' },
  { id: 'speak', label: 'Speak', icon: Mic, path: '/app/azaris' },
  { id: 'updates', label: 'Updates', icon: Bell, path: '/app/updates' },
  { id: 'review', label: 'Review', icon: Inbox, path: '/app/review' },
  { id: 'documents', label: 'Documents', icon: FileText, path: '/app/documents' },
  { id: 'routine', label: 'Routine', icon: CalendarClock, path: '/app/cron' },
  { id: 'memories', label: 'Memories', icon: Brain, path: '/app/memories' },
  { id: 'files', label: 'Files', icon: FolderTree, path: '/app/files' },
  { id: 'activity', label: 'Activity', icon: Activity, path: '/app/activity' },
  { id: 'terminal', label: 'Terminal', icon: TerminalSquare, path: '/app/terminal' },
  { id: 'logs', label: 'Logs', icon: ScrollText, path: '/app/logs' },
]

const otherPages: readonly PageInfo[] = [
  { id: 'skills', label: 'Skills', icon: BookOpen, path: '/app/files/skills' },
  { id: 'agent-settings', label: 'Agent settings', icon: Cog, path: '/app/settings/agent' },
  { id: 'settings', label: 'Settings', icon: Cog, path: '/app/settings' },
  { id: 'usage', label: 'Usage', icon: BarChart3, path: '/app/usage' },
]

export const pages: readonly PageInfo[] = [...agentPages, ...otherPages]
export const pageInfo = (id: PageId) => pages.find(p => p.id === id)!

/** The two that show a chat. Speak is the same one, out loud. */
export const isChatPage = (id: PageId) => id === 'chat' || id === 'speak'

/** Pages about the whole workspace. They cover the frame instead of sitting in it. */
export const isAccountPage = (id: PageId) => id === 'settings' || id === 'usage'
