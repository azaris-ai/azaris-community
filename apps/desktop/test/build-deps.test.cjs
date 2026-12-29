// Build-only overrides that keep npm audit clean: minimatch >= 11.0.8 for
// electron-builder (GHSA-g3hv-75wg-m249, GHSA-c859-jr93-m5j4) and rimraf 6
// under temp so glob 7 (GHSA-c6wh-w8c3-cv3g) leaves the tree. plist 5 clears
// GHSA-rwwr-mcmf-whxp for electron-builder, osx-sign and universal, which all
// pin 3.x. Checks the lock and the API surface the overridden callers use.
const {test} = require('node:test')
const assert = require('node:assert/strict')
const {mkdirSync, mkdtempSync, readFileSync, readdirSync, existsSync, rmSync, writeFileSync} = require('node:fs')
const {tmpdir} = require('node:os')
const {join} = require('node:path')

const desktop = join(__dirname, '..')
const pkg = JSON.parse(readFileSync(join(desktop, 'package.json'), 'utf8'))
const lock = JSON.parse(readFileSync(join(desktop, 'package-lock.json'), 'utf8'))
const modules = join(desktop, 'node_modules')
const from = (dir, id) => require(require.resolve(id, {paths: [join(modules, dir)]}))
const ver = v => v.split('.').map(Number)
const below = (v, max) => { const a = ver(v), b = ver(max); for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] < b[i]; return false }
const locked = name => Object.entries(lock.packages).filter(([p]) => p.endsWith('node_modules/' + name))

test('no vulnerable minimatch or glob is locked, and both stay out of the app', () => {
  assert.equal(pkg.overrides['minimatch@>=7.0.0 <11.0.8'], '^11.0.20')
  assert.deepEqual(pkg.overrides.temp, {rimraf: '^6.1.6'})
  for (const [path, meta] of locked('minimatch')) {
    assert.ok(ver(meta.version)[0] < 7 || !below(meta.version, '11.0.8'), path + ' ' + meta.version)
    assert.ok(meta.dev, path + ' is build-only')
  }
  for (const [path, meta] of locked('glob')) {
    assert.ok(!below(meta.version, '14.0.6'), path + ' ' + meta.version)
    assert.ok(meta.dev, path + ' is build-only')
  }
  for (const [path, meta] of locked('rimraf')) assert.ok(ver(meta.version)[0] >= 6, path + ' ' + meta.version)
})

test('electron-builder file filters behave on minimatch 11', () => {
  const {FileMatcher} = from('app-builder-lib', 'app-builder-lib/out/fileMatcher')
  const {hasMagic} = from('app-builder-lib', 'app-builder-lib/out/util/filter')
  const {Minimatch} = from('app-builder-lib', 'minimatch')
  assert.equal(hasMagic(new Minimatch('picker/**', {dot: true})), true)
  assert.equal(hasMagic(new Minimatch('main.cjs', {dot: true})), false)
  // Elsewhere than on a Mac there are only x64 builds, but the tests run on any computer.
  const arch = process.platform === 'darwin' ? process.arch : 'x64'
  const {files} = require('../packaging.cjs').configuration('preview', process.platform, arch)
  const root = mkdtempSync(join(tmpdir(), 'builder-filter-'))
  try {
    const matcher = new FileMatcher(root, root, s => s, [...files, '!**/*.map'])
    const filter = matcher.createFilter()
    const stat = dir => ({isDirectory: () => dir, isFile: () => !dir})
    const keep = (rel, dir = false) => filter(join(root, rel), stat(dir))
    assert.ok(keep('main.cjs'))
    assert.ok(keep('picker', true), 'partial match lets the walker enter picker/')
    assert.ok(keep('picker/index.html'))
    assert.ok(keep('dist', true))
    assert.ok(keep('dist/azaris.svg'))
    assert.ok(!keep('dist/resources/replay'))
    assert.equal(keep('dist/mac/main.js'), process.platform === 'darwin')
    assert.ok(!keep('dist/mac-meta/main.json'))
    assert.ok(!keep('mac/src/index.ts'))
    assert.ok(!keep('prepare.mjs'))
    assert.ok(!keep('picker/app.js.map'), 'negation still excludes')
  } finally {
    rmSync(root, {recursive: true, force: true})
  }
})

test('@electron/universal matchBase calls work on minimatch 11', () => {
  const {minimatch} = from('@electron/universal', 'minimatch')
  assert.equal(minimatch('Contents/Resources/app.asar.unpacked/x/addon.node', '*.node', {matchBase: true}), true)
  assert.equal(minimatch('Contents/Info.plist', '*.node', {matchBase: true}), false)
})

test('temp keeps its sync cleanup on rimraf 6; its async cleanup is unused', () => {
  const winstaller = join(modules, 'electron-winstaller')
  const temp = from('electron-winstaller', 'temp')
  temp.track()
  const dir = temp.mkdirSync('azaris-build-deps')
  mkdirSync(join(dir, 'nested'))
  writeFileSync(join(dir, 'nested', 'file'), 'x')
  assert.equal(temp.cleanupSync().dirs, 1)
  assert.equal(existsSync(dir), false)
  // rimraf 6 dropped the callback API, so temp.cleanup(cb) throws. The only
  // temp user is electron-winstaller (Squirrel, not a target we build) and it
  // relies on track(), whose exit hook is the sync path above.
  const users = []
  const scan = d => { for (const e of readdirSync(d, {withFileTypes: true})) {
    const p = join(d, e.name)
    if (e.isDirectory()) scan(p)
    else if (p.endsWith('.js') && /require\(["']temp["']\)/.test(readFileSync(p, 'utf8'))) users.push(p)
  } }
  scan(join(winstaller, 'lib'))
  assert.equal(users.length, 1)
  assert.doesNotMatch(readFileSync(users[0], 'utf8'), /\.cleanup\b/)
  const dependents = Object.entries(lock.packages).filter(([, m]) => m.dependencies && 'temp' in m.dependencies)
  assert.deepEqual(dependents.map(([p]) => p), ['node_modules/electron-winstaller'])
})

test('no vulnerable plist is locked, and it stays out of the app', () => {
  assert.equal(pkg.overrides.plist, '5.2.2')
  assert.deepEqual(locked('plist').map(([path, meta]) => [path, meta.version, meta.dev]), [['node_modules/plist', '5.2.2', true]])
  const users = Object.entries(lock.packages).filter(([, m]) => m.dependencies && 'plist' in m.dependencies).map(([p]) => p).sort()
  assert.deepEqual(users, ['node_modules/@electron/osx-sign', 'node_modules/@electron/universal', 'node_modules/app-builder-lib'])
})

// plist 5 is ESM only with named exports. These three callers are CommonJS and
// load it through require(), which needs Node 22.13 or later (see engines).
test('plist 5 loads in every CommonJS form the signing and packaging code uses', () => {
  for (const dir of ['app-builder-lib', '@electron/osx-sign', '@electron/universal']) {
    const mod = from(dir, 'plist')
    assert.equal(typeof mod.parse, 'function', dir)
    assert.equal(typeof mod.build, 'function', dir)
    // TypeScript's __importDefault wraps a module only without __esModule.
    // osx-sign reads provisioning profiles with plist_1.default.parse.
    const imported = mod.__esModule ? mod : {default: mod}
    assert.equal(typeof imported.default.parse, 'function', dir)
  }
  for (const file of ['sign.js', 'util-entitlements.js', 'util-provisioning-profiles.js']) {
    require(join(modules, '@electron/osx-sign/dist/cjs', file))
  }
})

const infoPlist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleName</key><string>Azaris &amp; Community — テスト</string>
  <key>CFBundleShortVersionString</key><string>0.6.5</string>
  <key>CFBundleURLTypes</key><array><dict>
    <key>CFBundleURLName</key><string>Azaris sign-in</string>
    <key>CFBundleURLSchemes</key><array><string>azaris-community</string></array>
  </dict></array>
  <key>ElectronAsarIntegrity</key><dict><key>Resources/app.asar</key><dict>
    <key>algorithm</key><string>SHA256</string><key>hash</key><string>00ff</string></dict></dict>
  <key>Empty</key><string></string><key>Count</key><integer>3</integer>
  <key>LSEnvironment</key><dict/><key>NSHighResolutionCapable</key><true/><key>Off</key><false/>
</dict></plist>`

test('electron-builder reads and rewrites Info.plist and entitlements unchanged on plist 5', async () => {
  const {parsePlistFile, savePlistFile} = from('app-builder-lib', 'app-builder-lib/out/util/plist')
  const dir = mkdtempSync(join(tmpdir(), 'plist-'))
  try {
    const file = join(dir, 'Info.plist')
    writeFileSync(file, infoPlist)
    const parsed = await parsePlistFile(file)
    assert.deepEqual(parsed, {
      CFBundleName: 'Azaris & Community — テスト', CFBundleShortVersionString: '0.6.5',
      CFBundleURLTypes: [{CFBundleURLName: 'Azaris sign-in', CFBundleURLSchemes: ['azaris-community']}],
      ElectronAsarIntegrity: {'Resources/app.asar': {algorithm: 'SHA256', hash: '00ff'}},
      Empty: '', Count: 3, LSEnvironment: {}, NSHighResolutionCapable: true, Off: false,
    })
    await savePlistFile(file, parsed)
    assert.deepEqual(await parsePlistFile(file), parsed)
    assert.match(readFileSync(file, 'utf8'), /^<\?xml[^>]+>\s*<!DOCTYPE plist PUBLIC/)
    // Real files: the signed entitlements, and Electron's own when installed.
    const real = [join(desktop, 'entitlements.mac.plist'), join(modules, 'electron/dist/Electron.app/Contents/Info.plist')]
    assert.deepEqual(await parsePlistFile(real[0]), {'com.apple.security.cs.allow-jit': true, 'com.apple.security.device.audio-input': true,
      'com.apple.security.personal-information.calendars': true, 'com.apple.security.personal-information.addressbook': true,
      'com.apple.security.automation.apple-events': true})
    for (const source of real.filter(existsSync)) {
      const value = await parsePlistFile(source)
      await savePlistFile(file, value)
      assert.deepEqual(await parsePlistFile(file), value, source)
    }
  } finally {
    rmSync(dir, {recursive: true, force: true})
  }
})

test('osx-sign reads our entitlements and rewrites sandboxed ones on plist 5', async t => {
  const {preAutoEntitlements} = require(join(modules, '@electron/osx-sign/dist/cjs/util-entitlements.js'))
  const {parse} = from('@electron/osx-sign', 'plist')
  const dir = mkdtempSync(join(tmpdir(), 'sign-'))
  t.after(() => rmSync(dir, {recursive: true, force: true}))
  const app = join(dir, 'T.app')
  const info = join(app, 'Contents/Info.plist')
  mkdirSync(join(app, 'Contents'), {recursive: true})
  writeFileSync(info, infoPlist.replace('<dict>', '<dict><key>CFBundleIdentifier</key><string>ai.azaris.test</string>'))
  const opts = {app, platform: 'darwin'}
  const computed = {identity: {name: 'Developer ID Application: Throwaway (ABCDEFGHIJ)'}}
  // Our release entitlements have no sandbox, so osx-sign parses and keeps them.
  const before = readFileSync(info, 'utf8')
  assert.equal(await preAutoEntitlements(opts, {entitlements: join(desktop, 'entitlements.mac.plist')}, computed), undefined)
  assert.equal(readFileSync(info, 'utf8'), before)
  const file = await preAutoEntitlements(opts, {entitlements: ['com.apple.security.app-sandbox']}, computed)
  t.after(() => rmSync(join(file, '..'), {recursive: true, force: true}))
  assert.deepEqual(parse(readFileSync(file, 'utf8')), {
    'com.apple.security.app-sandbox': true, 'com.apple.application-identifier': 'ABCDEFGHIJ.ai.azaris.test',
    'com.apple.developer.team-identifier': 'ABCDEFGHIJ', 'com.apple.security.application-groups': ['ABCDEFGHIJ.ai.azaris.test'],
  })
  assert.equal(parse(readFileSync(info, 'utf8')).ElectronTeamID, 'ABCDEFGHIJ')
})
