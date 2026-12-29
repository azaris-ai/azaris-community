import type { PageId } from './app/pages'
import { showBrowser } from './app/browserDock'
import { connectorLink } from './connectorLinks'
import { openOverlay } from './app/overlays'
import { navigate, pagePath } from './app/router'

// Links an agent writes that point inside this app. They open in place. The app has no address of its own that others know, so only this
// origin and bare /app paths count.

const panels = {
  integrations: 'Open integrations', channels: 'Open ways to talk', review: 'Open Review', documents: 'Open Documents',
  routine: 'Open Routine', memories: 'Open Memories', files: 'Open Files', browser: 'Open the browser', settings: 'Open settings',
} as const
export type Panel = keyof typeof panels
export const panelLabel = (panel: Panel) => panels[panel]

export type AppLink = { href: string; panel?: Panel; card?: string }
export type ReplyAction = { key: string; panel: Panel; card?: string }

const tabs: Record<string, Panel> = {
  '/app/review': 'review', '/app/documents': 'documents', '/app/cron': 'routine', '/app/memories': 'memories',
  '/app/files': 'files', '/app/settings/agent': 'settings',
}

/** What a link points at inside the app, or nothing for any other address. */
export function appLink(href: string | undefined, origin = window.location.origin): AppLink | undefined {
  // Never throws: a reply can hold any text at all.
  try {
    if (!href || /^#/.test(href)) return
    const url = new URL(href, origin)
    if (url.origin !== origin) return
    const path = url.pathname.replace(/\/+$/, '') || '/'
    if (path !== '/app' && !path.startsWith('/app/')) return
    const query = url.searchParams, panel = query.get('panel') ?? ''
    if (path === '/app/integrations' && !query.has('open')) query.set('plugins', '1')
    const view = connectorLink(query)
    if (view) return { href: path + url.search, panel: view.kind === 'talk' ? 'channels' : 'integrations', card: view.id }
    if (Object.hasOwn(panels, panel)) return { href: path + url.search, panel: panel as Panel }
    return { href: path + url.search + url.hash, panel: tabs[path] }
  } catch { return }
}

const actionOf = (link: AppLink | undefined): ReplyAction | undefined =>
  link?.panel && { key: link.panel + ':' + (link.card ?? ''), panel: link.panel, card: link.card }
export const linkAction = (href: string | undefined) => actionOf(appLink(href))

export function openAction({ panel, card }: ReplyAction, agent: string) {
  if (panel === 'integrations') openOverlay({ kind: 'plugins', id: card })
  else if (panel === 'channels') openOverlay({ kind: 'talk', id: card })
  else if (panel === 'browser') showBrowser(agent)
  else navigate(pagePath((panel === 'settings' ? 'agent-settings' : panel) as PageId, agent), { phone: 'workspace' })
}
