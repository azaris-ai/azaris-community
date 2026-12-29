// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { start, stop, until } from '../mock/testing'
import {
  createSection, deleteSection, getPrefs, inSidebarOrder, mergePrefs, moveAgent, moveSection, normalize, renameSection,
  resetPrefsForTests, setPinned, syncPrefs, toggleFavorite, toggleSection,
} from './workspacePrefs'

const agents = ['a', 'b', 'c', 'd'].map(id => ({ id, name: id.toUpperCase(), color: '#3868ee' }))
const layout = () => {
  const { sections, assignments } = getPrefs()
  const inside = (section?: string) => inSidebarOrder(agents).filter(x => assignments[x.id] === section).map(x => x.id)
  return [...sections.map(s => [s.name, ...inside(s.id)]), inside()]
}
let server: ReturnType<typeof start>
beforeEach(() => { server = start() })
afterEach(stop)

it('groups agents in sections, and lets them go when a section is deleted', () => {
  const clients = createSection('b')
  renameSection(clients, '  Clients  ')
  const team = createSection()
  moveAgent('c', clients)
  expect(layout()).toEqual([['Clients', 'b', 'c'], ['New section'], ['a', 'd']])
  moveSection(team, clients)
  toggleSection(team)
  expect(getPrefs().sections).toMatchObject([{ id: team, collapsed: true }, { id: clients }])
  deleteSection(clients)
  expect(layout()).toEqual([['New section'], ['a', 'b', 'c', 'd']])
})

it('keeps the order agents were dragged into, and lists sections first', () => {
  const section = createSection('d')
  moveAgent('b', section, ['c', 'b', 'd', 'a'])
  expect(layout()).toEqual([['New section', 'b', 'd'], ['c', 'a']])
  expect(inSidebarOrder(agents).map(x => x.id)).toEqual(['b', 'd', 'c', 'a'])
})

it('keeps only the pages moved off their usual side', () => {
  setPinned('memories', false)
  setPinned('terminal', true)
  expect(getPrefs().topBar).toEqual({ memories: false, terminal: true })
  setPinned('memories', true)
  expect(getPrefs().topBar).toEqual({ terminal: true })
})

it('saves to the server and takes newer choices from it', async () => {
  createSection('a')
  await until(() => (server.preferences() as { sections?: unknown[] }).sections?.length === 1)
  localStorage.clear()
  resetPrefsForTests()
  expect(getPrefs().sections).toEqual([])
  await syncPrefs()
  expect(layout()[0]).toEqual(['New section', 'a'])
})

it('keeps an edit the server has not seen, and sends it on the next load', async () => {
  vi.stubGlobal('fetch', async () => { throw TypeError('offline') })
  createSection('a')
  await syncPrefs()
  expect(getPrefs().sections).toHaveLength(1)
  vi.stubGlobal('fetch', server.fetch)
  resetPrefsForTests()
  await syncPrefs()
  expect(server.preferences()).toMatchObject({ sections: [{ name: 'New section' }] })
})

it('puts only what changed here into the server’s newest copy', async () => {
  const mine = createSection('a')
  await syncPrefs()
  // Another device renames that section and adds its own.
  const theirs = server.preferences() as ReturnType<typeof getPrefs>
  await server.fetch('/api/preferences', { method: 'POST', body: JSON.stringify({
    ...theirs, revision: 1, sections: [{ id: mine, name: 'Clients' }, { id: 's2', name: 'Team' }], assignments: { ...theirs.assignments, b: 's2' }, topBar: { files: false },
  }) })
  toggleSection(mine)
  setPinned('memories', false)
  toggleFavorite('gpt-6-luna')
  await syncPrefs()
  const both = {
    sections: [{ id: mine, name: 'Clients', collapsed: true }, { id: 's2', name: 'Team' }],
    assignments: { a: mine, b: 's2' }, order: [], topBar: { files: false, memories: false }, favorites: ['gpt-6-luna'],
  }
  expect(server.preferences()).toEqual(both)
  expect(getPrefs()).toEqual(both)
  deleteSection('s2')
  await syncPrefs()
  expect(server.preferences()).toMatchObject({ sections: [{ id: mine }], assignments: { a: mine } })
})

it('puts its change into a copy that became newer while it was sending', async () => {
  const mine = createSection('a')
  await syncPrefs()
  let raced = false
  vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
    // Another device saves between this one's read and write.
    if (init?.method === 'POST' && !raced) {
      raced = true
      const now = await (await server.fetch('/api/preferences')).json()
      await server.fetch('/api/preferences', { method: 'POST', body: JSON.stringify({ ...now, sections: [...now.sections, { id: 's2', name: 'Team' }], favorites: ['gpt-6-sol'] }) })
    }
    return server.fetch(path, init)
  })
  renameSection(mine, 'Clients')
  toggleFavorite('claude-opus-5-6')
  await syncPrefs()
  const both = { sections: [{ id: mine, name: 'Clients' }, { id: 's2', name: 'Team' }], favorites: ['gpt-6-sol', 'claude-opus-5-6'] }
  expect(server.preferences()).toMatchObject(both)
  expect(getPrefs()).toMatchObject(both)
})

it('takes the favorite models an earlier release kept in the browser', async () => {
  localStorage.setItem('azaris.community.favorite-models', JSON.stringify(['gpt-6-luna', 7]))
  resetPrefsForTests()
  await syncPrefs()
  expect(server.preferences()).toMatchObject({ favorites: ['gpt-6-luna'] })
  toggleFavorite('gpt-6-luna')
  resetPrefsForTests()
  expect(getPrefs().favorites).toEqual([])
})

it('starts each edit from what another tab of this browser saved', () => {
  const first = createSection()
  const shared = JSON.parse(localStorage.getItem('azaris.community.workspace.v1')!)
  localStorage.setItem('azaris.community.workspace.v1', JSON.stringify({ ...shared, sections: [...shared.sections, { id: 's2', name: 'Team' }] }))
  toggleSection(first)
  expect(getPrefs().sections).toMatchObject([{ id: first, collapsed: true }, { id: 's2' }])
})

it('merges the order of sections and agents by who moved them', () => {
  const at = (ids: string, order: string[] = []) => ({ sections: [...ids].map(id => ({ id, name: id })), assignments: {}, order, topBar: {}, favorites: [] as string[] })
  const names = (p: ReturnType<typeof at>) => p.sections.map(s => s.id).join('')
  expect(names(mergePrefs(at('abc'), at('cab'), at('abcd')))).toBe('cabd')
  expect(names(mergePrefs(at('abc'), at('abc'), at('cba')))).toBe('cba')
  expect(names(mergePrefs(at('ab'), at('xab'), at('ab')))).toBe('xab')
  expect(names(mergePrefs(at('abc'), at('ac'), at('cbad')))).toBe('cad')
  expect(mergePrefs(at('', ['1', '2']), at('', ['1', '2']), at('', ['2', '1'])).order).toEqual(['2', '1'])
  expect(mergePrefs(at('', ['1', '2']), at('', ['2', '1']), at('', ['1', '2', '3'])).order).toEqual(['2', '1'])
})

it('moves the pins of earlier releases over', async () => {
  localStorage.setItem('azaris.community.topBar.v1', JSON.stringify(['Files', 'Documents']))
  resetPrefsForTests()
  await syncPrefs()
  expect(server.preferences()).toMatchObject({ topBar: { routine: false, memories: false } })
})

it('drops only what it cannot read', () => {
  expect(normalize({ sections: [{ id: 's', name: 'Ok' }, { id: 's', name: 'Twice' }, 7], assignments: { a: 's', b: 3 }, order: ['a', null], topBar: 'x' }))
    .toEqual({ sections: [{ id: 's', name: 'Ok' }], assignments: { a: 's' }, order: ['a'], topBar: {}, favorites: [] })
  expect(normalize(null)).toEqual({ sections: [], assignments: {}, order: [], topBar: {}, favorites: [] })
})
