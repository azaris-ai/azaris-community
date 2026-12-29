import { featuredIntegrations } from './featuredIntegrations'
import { allowed, type Account, type AppAgent, type AppsState, type Catalog, type Toolkit } from './api'

// The tiles of the page: the ones with a place of their own, and every other
// app Composio reaches.

export type Tile = {
  id: string; name: string; category: string; icon: string; words: string
  /** The card that connects it with the owner's own key or sign-in. */
  app?: string
  /** Its name at Composio. */
  toolkit?: string
  about?: string
  /** Under the name, instead of the category. */
  line?: string
  more?: boolean
}

const categories = ['Work & docs', 'Product & code', 'Money & sales', 'Meetings & content', 'Home & devices']

/** Any order, every word. */
export function matches(query: string, ...texts: (string | undefined)[]) {
  const all = texts.join(' ').toLowerCase()
  return query.trim().toLowerCase().split(/\s+/).every(word => all.includes(word))
}

export function buildTiles(catalog?: Catalog): Tile[] {
  const tiles = featuredIntegrations.map((t): Tile => ({
    id: t.id, name: t.name, category: t.category, line: t.line, icon: t.icon, words: `${t.id} ${t.keywords ?? ''}`,
    app: !catalog || catalog.apps[t.id] ? t.id : undefined, toolkit: t.toolkit,
  }))
  const more = (catalog?.more ?? []).map((m): Tile => ({
    id: m.id, name: m.name, category: m.category, icon: 'app:' + (m.toolkit ?? m.id), words: `${m.id} ${m.words ?? ''}`,
    toolkit: m.toolkit ?? m.id, about: m.about, more: true,
  }))
  // In each group the other apps follow the last tile that only Composio connects.
  return categories.flatMap(category => {
    const own = tiles.filter(t => t.category === category), at = own.map(t => !t.app).lastIndexOf(true) + 1
    return [...own.slice(0, at), ...more.filter(t => t.category === category), ...own.slice(at)]
  })
}

/** The tile a link means: by its own id, its name at Composio, or one of an
 * app's accounts. */
export function findTile(tiles: Tile[], id?: string): Tile | undefined {
  if (!id) return
  const base = id.replace(/^(app|guide):/, '').replace(/^composio$/, 'composio_connect')
  // Inkbox belongs to Ways to talk, but its key is kept here.
  if (base === 'inkbox') return { id: 'inkbox', name: 'Inkbox', category: 'Productivity', icon: 'inkbox', words: '', app: 'inkbox' }
  return tiles.find(t => t.id === base) ?? tiles.find(t => t.toolkit === base) ?? tiles.find(t => t.app === base.replace(/[_-]\d+$/, ''))
}

/** An app inside one of the owner's Composio accounts. An earlier release
 * could leave more than one. */
export type Via = { composio: Account; toolkit: Toolkit }
export type Connection = { accounts: Account[]; via: Via[]; toolkit?: Toolkit; composio?: Account }

/** What a tile is connected to: its own accounts, the owner's Composio, or both. */
export function connectionOf(tile: Tile, state?: AppsState): Connection {
  const accounts = tile.app ? state?.accounts.filter(a => a.app === tile.app) ?? [] : []
  const all = state?.accounts.filter(a => a.app === 'composio_connect') ?? []
  const via = all.flatMap(composio => composio.toolkits?.filter(t => t.connected && t.id === tile.toolkit).map(toolkit => ({ composio, toolkit })) ?? [])
    .sort((a, b) => Number(!!a.composio.problem) - Number(!!b.composio.problem))
  return { accounts, via, composio: via[0]?.composio ?? all.find(a => !a.problem) ?? all[0], toolkit: via[0]?.toolkit }
}

export const isConnected = ({ accounts, toolkit }: Connection) => accounts.length > 0 || !!toolkit

/** The agents that can use a tile's app, or nothing when all of them can. */
export function narrowed({ accounts, via }: Connection, agents: AppAgent[]) {
  const can = agents.filter(({ id }) => accounts.some(a => allowed(a.access, id)) || via.some(v => allowed(v.toolkit.access, id) && allowed(v.composio.access, id)))
  if (can.length === agents.length) return
  return { can, line: !can.length ? 'No agents' : can.length === 1 ? can[0].name + ' only' : `${can.length} of ${agents.length} agents` }
}

export function shownTiles(tiles: Tile[], query: string, all: boolean, connected: (tile: Tile) => boolean) {
  const q = query.trim().toLowerCase()
  if (!q) return tiles.filter(t => !t.more || all || connected(t))
  const found = tiles.filter(t => matches(q, t.name, t.words, t.category))
  const rank = (t: Tile) => (t.name.toLowerCase() === q ? 0 : 2) + (t.more ? 1 : 0)
  return found.sort((a, b) => rank(a) - rank(b))
}

const lowerFirst = (s: string) => s.charAt(0).toLowerCase() + s.slice(1)

/** "a and b", or "a, b; c; and d" when a phrase has commas of its own. */
export function joinPhrases(phrases: string[]) {
  const all = phrases.map(lowerFirst)
  if (all.length < 3) return all.join(' and ')
  const sep = all.some(p => p.includes(',')) ? '; ' : ', '
  return all.slice(0, -1).join(sep) + sep + 'and ' + all.at(-1)
}
