import type { ReactNode } from 'react'
import { CalendarClock, MessageCircle } from 'lucide-react'

// Who wrote a message the owner didn't: a routine, or another agent.

export const senderId = ({ routine, from }: { routine?: string; from?: string }) =>
  routine ? 'routine:' + routine : from ? 'from:' + from : undefined

export function SenderName({ senderId }: { senderId?: string }) {
  const [, kind, name] = /^(routine|from):(.+)$/s.exec(senderId ?? '') ?? []
  if (!name) return null
  const Icon = kind === 'routine' ? CalendarClock : MessageCircle
  return <p className="flex items-center gap-1.5 text-[11px] text-muted-foreground/70">
    <Icon className="size-3"/><span className="font-medium">{kind === 'routine' ? name : 'From ' + name}</span>{kind === 'routine' && <span>· routine</span>}
  </p>
}

export const SenderNamesBridge = ({ children }: { children: ReactNode }) => <>{children}</>
