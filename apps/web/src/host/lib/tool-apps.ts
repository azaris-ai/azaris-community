import { apps } from '../../appDirectory'
import { providerLogo } from './provider-logo'

const names = new Map(apps.map(app => [app.slug, app.name]))

/** The app behind Composio a tool belongs to: TRELLO_ADD_CARDS is Trello's. */
export function toolApp(tool: string) {
  const slug = /^mcp__(?:apps|asks)__([A-Z0-9_]+?)(?:_[0-9a-f]{6})?$/.exec(tool)?.[1]
  if (!slug || slug.startsWith('COMPOSIO_')) return null
  for (let end = slug.lastIndexOf('_'); end > 0; end = slug.lastIndexOf('_', end - 1)) {
    const app = slug.slice(0, end).toLowerCase(), name = names.get(app)
    if (name) return { name, action: slug.slice(end + 1), logo: providerLogo(app) }
  }
  return null
}
