import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { expect, it } from 'vitest'
import { accountName, allowed, isOpen } from './api'
import { catalog } from '../../mock/apps'
import { buildTiles, findTile, joinPhrases, narrowed, shownTiles } from './catalog'
import { composioApps } from './composioApps'
import { featuredIntegrations } from './featuredIntegrations'

const tiles = buildTiles(catalog)

it('gives every tile a name, a logo of its own and one address', () => {
  expect(new Set(tiles.map(t => t.id)).size).toBe(tiles.length)
  for (const { icon } of featuredIntegrations)
    expect(existsSync(new URL('../../providers/' + icon + '.svg', import.meta.url)) || existsSync(new URL('../../providers/' + icon + '.png', import.meta.url)), icon).toBe(true)
  // Channels live in Ways to talk.
  for (const id of ['telegram', 'slack', 'discord']) expect(featuredIntegrations.some(t => t.id === id)).toBe(false)
})

it('finds a card by any name a link may use', () => {
  expect(findTile(tiles, 'google_calendar')?.name).toBe('Google Calendar')
  expect(findTile(tiles, 'googlecalendar')?.name).toBe('Google Calendar')
  expect(findTile(tiles, 'github_2')?.name).toBe('GitHub')
  expect(findTile(tiles, 'composio')?.app).toBe('composio_connect')
  expect(findTile(tiles, 'zotero')?.more).toBe(true)
  expect(findTile(tiles, 'inkbox')?.name).toBe('Inkbox')
  expect(findTile(tiles, 'never-heard-of')).toBeUndefined()
})

it('puts the exact name first and keeps connected apps in sight', () => {
  expect(shownTiles(tiles, 'notion', false, () => false)[0].name).toBe('Notion')
  expect(shownTiles(tiles, '', false, t => t.id === 'zotero').map(t => t.id)).toContain('zotero')
  expect(shownTiles(tiles, 'calendar google', false, () => false).map(t => t.id)).toContain('google_calendar')
})

it('keeps each group of apps together, and every app in one', () => {
  const groups = tiles.map(t => t.category).filter((c, i, all) => c !== all[i - 1])
  expect(groups).toEqual(['Work & docs', 'Product & code', 'Money & sales', 'Meetings & content', 'Home & devices'])
  expect(tiles.length).toBe(featuredIntegrations.length + catalog.more.length)
})

it('says who can use an app only when it is not everybody', () => {
  const agents = [{ id: 'a', name: 'Atlas', color: '' }, { id: 'b', name: 'Fern', color: '' }, { id: 'c', name: 'Cleo', color: '' }]
  const with_ = (access?: { later: boolean; agents: Record<string, boolean> }) => narrowed({ accounts: [{ id: 'notion', app: 'notion', tools: 1, access }], via: [] }, agents)?.line
  expect(with_()).toBeUndefined()
  expect(with_({ later: false, agents: { a: true } })).toBe('Atlas only')
  expect(with_({ later: true, agents: { a: false } })).toBe('2 of 3 agents')
  expect(with_({ later: false, agents: {} })).toBe('No agents')
  expect(allowed({ later: true, agents: { a: false } }, 'new')).toBe(true)
  expect(isOpen({ later: true, agents: { a: true } }, agents)).toBe(true)
  // Composio switched off for an agent takes its apps along.
  const composio = { id: 'composio_connect', app: 'composio_connect', tools: 1, access: { later: false, agents: { a: true } } }
  expect(narrowed({ accounts: [], via: [{ composio, toolkit: { id: 'x', connected: true, allow: false, switch: '', what: '' } }] }, agents)?.line).toBe('Atlas only')
})

it('names accounts, never their ids', () => {
  const { github } = catalog.apps
  expect(accountName({ id: 'github_3', app: 'github', tools: 0 }, github)).toBe('Account 3')
  expect(accountName({ id: 'github', app: 'github', label: 'Work', tools: 0 }, github)).toBe('Work')
})

it('joins what an app can do into one sentence', () => {
  expect(joinPhrases(['Read mail', 'Send mail'])).toBe('read mail and send mail')
  expect(joinPhrases(['Create, edit', 'Search', 'Manage'])).toBe('create, edit; search; and manage')
  for (const { can } of Object.values(composioApps)) expect(can.length).toBeGreaterThan(0)
})

it('never stores or logs a key in the browser', () => {
  const folder = new URL('.', import.meta.url)
  for (const file of readdirSync(folder).filter(f => /\.tsx?$/.test(f) && !f.includes('.test.') && !f.startsWith('Telegram')))
    expect(readFileSync(new URL(file, folder), 'utf8')).not.toMatch(/localStorage|sessionStorage|console\./)
})
