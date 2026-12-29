import { appLink as read, panelLabel as label, type Panel } from '../../replyLinks'

// Links in a reply that point inside this app, as src/replyLinks.ts reads them.

/** The hosted product also has the agent's browser beside the chat. */
export type PanelName = Panel | 'browser'
export type AppLink =
  | { kind: 'page'; href: string }
  | { kind: 'panel'; panel: PanelName; agentId: string | null; card?: string; href: string }

export function appLink(href: string | null | undefined, origin: string): AppLink | null {
  const link = read(href ?? undefined, origin)
  if (!link) return null
  return link.panel ? { kind: 'panel', panel: link.panel, agentId: null, card: link.card, href: link.href } : { kind: 'page', href: link.href }
}

export const panelLabel = (panel: PanelName) => panel === 'browser' ? 'Open browser' : label(panel)
