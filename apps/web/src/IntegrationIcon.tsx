import { ProviderIcon } from '@azaris/ui/provider-icon'
import { apps } from './appDirectory'

// The same artwork as Azaris, bundled for featured apps and native connectors.
// Only published toolkit slugs can request an additional logo in Live.
const bundled = import.meta.glob<string>('./providers/*.svg', {
  eager: true, query: '?url&no-inline', import: 'default',
})
const toolkits = new Set(apps.map(app => app.slug))

const badges = new Map([
  ['teams', 'microsoft_teams'], ['whatsapp_channel', 'whatsapp'], ['whatsapp_cloud', 'whatsapp'],
  ['composio', 'composio_connect'], ['google_calendar', 'googlecalendar'], ['google_sheets', 'googlesheets'],
  ['google_docs', 'googledocs'], ['google_drive', 'googledrive'],
])

export const REMOTE_LOGO_BASE: string | undefined = undefined
export const GENERIC_ICONS = false

export function integrationLogo(id: string, live: boolean) {
  const app = id.startsWith('app:')
  const slug = app ? id.slice(4) : badges.get(id) ?? id
  if (!/^[a-z0-9_]+$/.test(slug)) return
  return bundled['./providers/' + slug + '.svg'] ??
    (live && app && REMOTE_LOGO_BASE && toolkits.has(slug) ? REMOTE_LOGO_BASE + slug : undefined)
}

// On a tile these wear their mail app's mark. A step in a chat keeps their own.
const marks = new Map([['google_workspace', 'gmail'], ['m365', 'outlook']])

/** The logo a tile wears. */
export const tileIcon = (id: string, live = false) => integrationLogo(marks.get(id) ?? id, live)

export function IntegrationIcon({id, live = false}: {id: string; live?: boolean}) {
  const provider = id.replace(/^app:/, '')
  return (
    <ProviderIcon
      src={tileIcon(id, live)}
      provider={provider}
      alt=""
      className="int-provider-logo"
      style={GENERIC_ICONS ? { filter: 'none' } : undefined}
      width={40}
      height={40}
      loading="lazy"
      referrerPolicy="no-referrer"
      fallback={
        <span className="int-tile-icon int-tile-icon-demo" aria-hidden="true">
          {provider.slice(0, 1).toUpperCase()}
        </span>
      }
    />
  )
}
