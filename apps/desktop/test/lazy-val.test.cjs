// The vendored lazy-val replacement (vendor/lazy-val): API behaviour that
// electron-updater relies on, and that the installed copy is the reviewed one.
const {test} = require('node:test')
const assert = require('node:assert/strict')
const {execFileSync} = require('node:child_process')
const {mkdtempSync, readFileSync, readdirSync, rmSync} = require('node:fs')
const {tmpdir} = require('node:os')
const {join} = require('node:path')

const desktop = join(__dirname, '..')
const source = join(desktop, 'vendor/lazy-val')
const pkg = JSON.parse(readFileSync(join(desktop, 'package.json'), 'utf8'))
const lock = JSON.parse(readFileSync(join(desktop, 'package-lock.json'), 'utf8'))
const {Lazy} = require(join(source, 'index.js'))

test('creator runs once, on first read, and its promise is reused', async () => {
  let calls = 0
  const lazy = new Lazy(() => { calls++; return Promise.resolve({dir: 'cache'}) })
  assert.equal(lazy.hasValue, false)
  assert.equal(calls, 0)
  const first = lazy.value
  assert.equal(lazy.hasValue, true)
  assert.equal(lazy.value, first)
  assert.deepEqual(await first, {dir: 'cache'})
  assert.equal(calls, 1)
})

test('a rejected promise is cached like upstream; a sync throw is retried', async () => {
  const rejected = new Lazy(() => Promise.reject(new Error('no config')))
  await assert.rejects(rejected.value, /no config/)
  assert.equal(rejected.hasValue, true)
  let n = 0
  const throwing = new Lazy(() => { if (n++ === 0) throw new Error('boom'); return Promise.resolve(2) })
  assert.throws(() => throwing.value, /boom/)
  assert.equal(throwing.hasValue, false)
  assert.equal(await throwing.value, 2)
})

test('assigning a value replaces the creator', async () => {
  let calls = 0
  const lazy = new Lazy(() => { calls++; return Promise.resolve(1) })
  lazy.value = Promise.resolve(5)
  assert.equal(lazy.hasValue, true)
  assert.equal(await lazy.value, 5)
  assert.equal(calls, 0)
})

test('every lazy-val in the lockfile is the vendored tarball', () => {
  const tarball = pkg.dependencies['lazy-val'].replace(/^file:/, '')
  assert.equal(pkg.overrides['lazy-val'], '$lazy-val')
  const entries = Object.entries(lock.packages).filter(([path]) => /(^|\/)node_modules\/lazy-val$/.test(path))
  assert.deepEqual(entries.map(([path]) => path), ['node_modules/lazy-val'])
  const [, meta] = entries[0]
  assert.equal(meta.resolved, 'file:' + tarball)
  assert.ok(!meta.dev, 'ships in app.asar')
  assert.equal(meta.version, JSON.parse(readFileSync(join(source, 'package.json'), 'utf8')).version)
})

test('the tarball and the installed copy match the reviewed source, license text included', () => {
  const files = readdirSync(source).sort()
  assert.ok(files.includes('LICENSE'))
  assert.equal(readFileSync(join(source, 'LICENSE'), 'utf8'), readFileSync(join(desktop, '../../LICENSE'), 'utf8'))
  const out = mkdtempSync(join(tmpdir(), 'lazy-val-'))
  try {
    // Git Bash tar treats a Windows drive letter as a remote host. Pass the
    // archive on stdin and set the extraction directory through Node.
    const archive = join(desktop, pkg.dependencies['lazy-val'].replace(/^file:/, ''))
    execFileSync('tar', ['xzf', '-'], {cwd:out, input:readFileSync(archive)})
    const packed = join(out, 'package')
    assert.deepEqual(readdirSync(packed).sort(), files)
    for (const f of files) assert.equal(readFileSync(join(packed, f), 'utf8'), readFileSync(join(source, f), 'utf8'), f)
  } finally {
    rmSync(out, {recursive: true, force: true})
  }
  const installed = join(desktop, 'node_modules/lazy-val')
  for (const f of files) assert.equal(readFileSync(join(installed, f), 'utf8'), readFileSync(join(source, f), 'utf8'), f)
  assert.equal(require.resolve('lazy-val', {paths: [join(desktop, 'node_modules/electron-updater')]}), join(installed, 'index.js'))
})
