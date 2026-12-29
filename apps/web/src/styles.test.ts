import { readdirSync, readFileSync } from 'node:fs'
import { expect, it } from 'vitest'

// Every page's styles stay loaded once the app is open, so a class name that
// two pages both use styles both of them.
const shared = /^(ui|az|int|pg|fr)-|^(dark|fl-badge)$/

it('gives each page its own class names', () => {
  const owner = new Map<string, string>(), clashes = new Set<string>()
  const root = new URL('./screens/', import.meta.url)
  for (const folder of readdirSync(root, { withFileTypes: true })) {
    if (!folder.isDirectory()) continue
    for (const file of readdirSync(new URL(folder.name + '/', root))) {
      if (!file.endsWith('.css')) continue
      const css = readFileSync(new URL(folder.name + '/' + file, root), 'utf8').replace(/\/\*[^]*?\*\//g, '')
      for (const [, selector] of css.matchAll(/([^{}]+)\{/g)) for (const [, name] of selector.matchAll(/\.([a-z][\w-]*)/gi)) {
        if (shared.test(name)) continue
        if ((owner.get(name) ?? folder.name) !== folder.name) clashes.add(name)
        else owner.set(name, folder.name)
      }
    }
  }
  expect([...clashes]).toEqual([])
})
