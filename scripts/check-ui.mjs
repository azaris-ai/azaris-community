// Keep the local npm link, published surface and version in agreement.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { lstatSync, readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

process.chdir(fileURLToPath(new URL('../', import.meta.url)))
const readJson = path => JSON.parse(readFileSync(path, 'utf8'))
const root = 'packages/ui'
const manifest = readJson(root + '/package.json')
const entries = {
  './agent-face': './AgentFace.tsx',
  './provider-icon': './ProviderIcon.tsx',
  './theme.css': './theme.css',
  './workspace-shell': './WorkspaceShell.tsx',
  './workspace-nav': './WorkspaceNav.tsx',
  './workspace-switcher': './WorkspaceSwitcher.tsx',
  './shell.css': './shell.css',
  './workspace-switcher.css': './workspace-switcher.css',
  './agent-transfer': './agent-transfer.ts',
}
const files = [...Object.values(entries).map(path => path.slice(2)), 'LICENSE']
const license = readFileSync('LICENSE', 'utf8')
assert.equal(readFileSync(root + '/LICENSE', 'utf8'), license, 'Shared UI must carry the complete Community license')
assert.ok(license.includes('“Commons Clause” License Condition v1.0') &&
  license.includes('Licensor: Azaris LLC') && license.includes('END OF TERMS AND CONDITIONS'))
assert.deepEqual(manifest, {
  name: '@azaris/ui', version: manifest.version, license: 'SEE LICENSE IN LICENSE', type: 'module',
  exports: entries, files, peerDependencies: {react: '^19.2.0'},
}, 'Review changes to the shared package contract before adding dependencies or exports')
const parse = version => {
  assert.match(version, /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/)
  return version.split('.').map(BigInt)
}
const version = parse(manifest.version)
assert.deepEqual(readdirSync(root).sort(), ['package.json', ...files].sort())
for (const name of ['package.json', ...files]) {
  const stat = lstatSync(root + '/' + name)
  assert.ok(stat.isFile() && !(stat.mode & 0o111) && stat.size <= 128 * 1024, 'Invalid UI file ' + name)
}
const lock = readJson('apps/web/package-lock.json').packages
assert.equal(lock['node_modules/@azaris/ui'].resolved, '../../packages/ui')
assert.equal(lock['../../packages/ui'].license, manifest.license)
assert.equal(lock['../../packages/ui'].version, manifest.version, 'Refresh the web lockfile after bumping @azaris/ui')

const base = process.argv[2]
if (base && !/^0{40}$/.test(base)) {
  assert.match(base, /^[a-f0-9]{40}$/)
  const git = (...args) => execFileSync('git', args, {encoding: 'utf8'}).trim()
  const path = root + '/package.json'
  if (git('ls-tree', base, '--', path) && git('diff', '--name-only', base, '--', root)) {
    const old = parse(JSON.parse(git('show', base + ':' + path)).version)
    const first = version.findIndex((part, i) => part !== old[i])
    assert.ok(first >= 0 && version[first] > old[first], 'Bump @azaris/ui when its files change')
  }
}
console.log('@azaris/ui ' + manifest.version + ' checked')
