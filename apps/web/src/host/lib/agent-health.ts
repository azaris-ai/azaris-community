// The server already says in plain words what went wrong with a reply.

export interface ProviderIssue {
  code: string
  /** `blocked` needs the owner. Anything else passes. */
  severity: 'blocked' | 'degraded'
  headline: string
  detail: string
  actionLabel?: string
  actionHref?: string
  secondary?: { label: string; href: string }
  command?: { label: string; text: string }
  autoContinue?: string
}

export const classifyProviderError = (_raw: string): ProviderIssue | null => null
export const turnErrorHeadline = (raw: string, _outage?: ProviderIssue | null) => raw
