// What /api/sessions sends, and what it adds up to.

export type Session = {
  id: string
  /** web, a channel's name, routine, agent, subagent or cli. */
  source: string
  title: string
  model?: string
  startedAt: number
  activeAt: number
  messages?: number
  input: number
  output: number
  /** In US dollars, as estimated from list prices. */
  cost: number | null
  parent?: string
  /** The routine it was a run of. */
  routine?: string
}

export type SessionList = {
  sessions: Session[]
  /** Whether the agent answered with its counts. */
  counted: boolean
  provider?: string
  /** Its model costs nothing per token. */
  plan: boolean
}

export type Entry = { id: string; role: 'user' | 'assistant' | 'tool' | 'note'; tool?: string; at?: number; text: string }

const labels: Record<string, string> = {
  web: 'Web', cli: 'CLI', telegram: 'Telegram', discord: 'Discord', slack: 'Slack', whatsapp: 'WhatsApp', imessage: 'iMessage', teams: 'Teams',
  signal: 'Signal', sms: 'SMS', email: 'Email', webhook: 'Webhook', phone: 'Phone call', agent: 'From an agent', routine: 'Scheduled', subagent: 'Sub-agent', gateway: 'Gateway',
}
export const sourceLabel = (source: string) => labels[source] ?? source.charAt(0).toUpperCase() + source.slice(1)

/** A routine's draft is the page asking, not a conversation. */
export const listed = (sessions: Session[]) => sessions.filter(s => s.source !== 'draft')
