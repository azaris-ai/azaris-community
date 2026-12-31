'use strict'
const {createHash} = require('node:crypto')
const {createReadStream, existsSync, statSync} = require('node:fs')
const {basename, join} = require('node:path')
const {cloudTarget} = require('./cloud-target.cjs')
const {stampedIdentity} = require('./identity.cjs')
const {parseVersion} = require('./versions.cjs')

const targets = {darwin:'mac', win32:'win', linux:'linux'}
const suffixes = {darwin:'dmg', win32:'exe', linux:'AppImage'}
const resourceFolders = {
  'win-x64': 'win-unpacked/resources',
  'linux-x64': 'linux-unpacked/resources',
}

function plan(mode, platform, arch, version) {
  if (!['preview', 'signed-preview', 'release'].includes(mode)) throw Error('Unknown packaging mode')
  if (!Object.hasOwn(targets, platform) || !(arch === 'x64' || (platform === 'darwin' && arch === 'arm64'))) {
    throw Error('Use a supported native desktop build host')
  }
  if (mode === 'signed-preview' && platform !== 'darwin') throw Error('Signed previews require macOS')
  const parsed = parseVersion(version)
  if (!parsed) throw Error('Expected a regular or nightly desktop version')
  const target = targets[platform]+'-'+arch
  const official = mode === 'release'
  const autoUpdate = platform === 'darwin' && official
  const identity = stampedIdentity(platform,{azarisOfficialRelease:autoUpdate})
  const stem = 'Azaris-'+version+'-'+target+(official ? '' : '-'+mode)
  return {
    // Only the internal Developer ID preview opens beta. Anyone can build the
    // plain preview from source, so it opens production like a release.
    cloudTarget: mode === 'signed-preview' ? 'beta' : 'production',
    identity, appName: identity.bundle,
    official, autoUpdate, platform, arch, target, version, stem,
    // What macOS is told. It refuses to install an update whose version is not
    // three numbers, so a nightly build gives the release it leads up to.
    bundleVersion: parsed.release,
    installer: stem+'.'+suffixes[platform],
    feed: identity.feed,
    output: mode === 'preview' ? 'dist/release' : 'dist/'+mode+'-'+target+'-'+version,
  }
}

// What macOS shows when it asks for each permission. All but the microphone are
// for Mac access, so nobody is asked before turning that on. macOS refuses
// outright if a line is missing. The helper asks for most of them, but macOS
// reads the lines from this app.
const calendar = 'Azaris lets your agent read your calendar and add events you approve.'
const reminders = 'Azaris lets your agent read your reminders and add ones you approve.'
const usage = Object.freeze({
  NSMicrophoneUsageDescription: 'Azaris uses the microphone when you talk to your agent.',
  NSDesktopFolderUsageDescription: 'Azaris lets your agent read files you keep on your Desktop.',
  NSDocumentsFolderUsageDescription: 'Azaris lets your agent read files in your Documents folder.',
  NSDownloadsFolderUsageDescription: 'Azaris lets your agent read files in your Downloads folder.',
  // macOS 14 split full access from adding, and reads only the longer name.
  NSCalendarsUsageDescription: calendar, NSCalendarsFullAccessUsageDescription: calendar,
  NSRemindersUsageDescription: reminders, NSRemindersFullAccessUsageDescription: reminders,
  NSContactsUsageDescription: 'Azaris lets your agent look up people in your contacts.',
  NSAppleEventsUsageDescription: 'Azaris lets your agent read and draft email in Mail and use Notes, asking you before it writes or sends anything.',
})

function configuration(mode, platform, arch) {
  const p = plan(mode, platform, arch, require('./package.json').version)
  const signed = mode !== 'preview' && platform !== 'linux'
  const entitlements = signed ? 'entitlements.mac.plist' : 'entitlements.preview.plist'
  // Running agents on the Mac: official builds only, and only on Apple silicon.
  // The Intel build carries the same two launchd files, so an update never
  // removes them from a bundle macOS knows them in.
  const hosting = p.official && platform === 'darwin'
  const config = {
    appId: p.identity.appId,
    productName: p.appName,
    directories: {output:p.output},
    artifactName: p.stem+'.${ext}',
    protocols: [{name:'Azaris sign-in', schemes:[p.identity.scheme]}],
    files: [...sources, 'picker/**', 'dist/azaris.svg', ...(platform === 'darwin' ? ['dist/mac/**'] : [])],
    // The helper stays outside app.asar, because macOS can't run a program from inside it.
    extraResources: [{from:'dist/resources',to:'community'},
      ...(platform === 'darwin' ? [{from:'dist/mac-helper/azaris-helper',to:'azaris-helper'}] : []),
      ...(hosting && arch === 'arm64' ? [{from:'dist-host/arm64',to:'host'}] : [])],
    // Where macOS looks for what SMAppService registers.
    ...(hosting ? {extraFiles:['LaunchDaemons/ai.azaris.host.daemon.plist','LaunchAgents/ai.azaris.desktop.agent.plist']
      .map(file => ({from:'mac/resources/host/'+basename(file),to:'Library/'+file}))} : {}),
    icon: 'dist/resources/icon.png',
    asar: true,
    electronFuses: fuses,
    // A nightly build reads latest-mac.yml too, on a feed of its own.
    detectUpdateChannel: false,
    publish: p.autoUpdate ? {provider:'generic', url:p.feed} : null,
    // productName is app.name at run time. The one above names the bundle.
    extraMetadata: {productName:p.identity.name, azarisOfficialRelease:p.autoUpdate, azarisCloudTarget:p.cloudTarget,
      license:'SEE LICENSE IN ../community/notices/Azaris-LICENSE.txt'},
    forceCodeSigning: signed,
    mac: {
      target: p.autoUpdate ? ['dmg','zip'] : ['dmg'],
      icon: 'dist/icon.icns', category: 'public.app-category.productivity',
      notarize: p.autoUpdate,
      bundleShortVersion: p.bundleVersion, bundleVersion: p.bundleVersion,
      hardenedRuntime: true,
      entitlements, entitlementsInherit: entitlements,
      ...(signed ? {} : {identity:'-'}),
      // build-host.mjs signed it with an entitlement and identifier of its own.
      ...(hosting ? {signIgnore:['Contents/Resources/host/lima/bin/limactl$']} : {}),
      // The second stops the update feed from putting an older version back.
      extendInfo: {...usage, ...(p.autoUpdate ? {ElectronSquirrelPreventDowngrades:true} : {})},
    },
    win: {target:'nsis', ...(signed ? {} : {signExecutable:false})},
    // Its own icon: electron-builder prefers mac.icon to the one above, and only a Mac makes that file.
    // No arguments: it would add --no-sandbox to the launcher, and AppRun already does so where there is no sandbox.
    linux: {target:'AppImage', category:'Utility', icon:'dist/resources/icon.png', executableArgs:[]},
  }
  // Also stops a release packaged without package-signed.cjs. electron-builder
  // rewrites the file list while it packs, so read it now.
  const parts = configuredParts(config)
  config.beforePack = () => requireMacAccess(p, presentFiles(p, parts))
  return config
}

// An official Mac release replaces the app that already gives agents access to
// people's Macs, so it must contain everything that app does. Paths are inside
// Contents. A build that lacks one would silently take that access away.
const macAccess = arch => ['Resources/app.asar/dist/mac/main.js', 'Resources/azaris-helper',
  'Library/LaunchDaemons/ai.azaris.host.daemon.plist', 'Library/LaunchAgents/ai.azaris.desktop.agent.plist',
  ...(arch === 'arm64' ? ['azarisd','lima/bin/limactl','lima/share/lima/lima-guestagent.Linux-aarch64.gz','lima/VERSION','lima/MANIFEST']
    .map(file => 'Resources/host/'+file) : [])]

function requireMacAccess(p, shipped) {
  if (!p.official || p.platform !== 'darwin') return
  const missing = macAccess(p.arch).filter(file => !shipped.some(path => file === path || file.startsWith(path+'/')))
  if (missing.length) throw Error('Official Mac releases are blocked until Mac access is included. This build would replace '+
    'the current Azaris Desktop without it. Missing: '+missing.join(', '))
}

// What the configuration puts in the bundle, and from where.
const configuredParts = config => [
  ...config.files.filter(file => file.startsWith('dist/mac/')).map(file => file.replace(/\/\*\*$/,''))
    .map(from => ({from, to:'Resources/app.asar/'+from})),
  ...(config.extraResources ?? []).map(({from,to}) => ({from, to:'Resources/'+to})),
  ...(config.extraFiles ?? []),
]

// The script that makes each part the build makes.
const makers = {'dist/mac':'mac/scripts/build.mjs', 'dist/mac-helper/azaris-helper':'mac/scripts/build-helper.mjs',
  'dist-host/arm64':'mac/scripts/build-host.mjs'}

/**
 * The parts of Mac access that will really be in the bundle: configured, and on
 * disk now. Before the build, the script that makes a part counts for it.
 */
function presentFiles(p, parts, {built = true, exists = path => existsSync(join(__dirname,path))} = {}) {
  if (p.platform !== 'darwin') return []
  return macAccess(p.arch).filter(file => parts.some(({from,to}) => {
    if (file !== to && !file.startsWith(to+'/')) return false
    return exists(!built && makers[from] ? makers[from] : from+file.slice(to.length))
  }))
}

// The main process. A test follows its requires and fails if one is missing here.
const sources = ['app-protocol.cjs', 'app-window.cjs', 'cloud-bridge.cjs', 'cloud-notifications.cjs', 'cloud-offer.cjs',
  'cloud-policy.cjs', 'cloud-preload.cjs', 'cloud-signin.cjs', 'cloud-target.cjs', 'cloud.cjs', 'identity.cjs', 'launch-guard.cjs',
  'mac-access.cjs', 'main.cjs', 'offline-page.cjs', 'one-window.cjs', 'page-closing.cjs', 'runtime.cjs', 'updater.cjs', 'versions.cjs', 'vm.cjs', 'window-state.cjs',
  'workspace-bridge.cjs', 'workspace-preload.cjs']

// Electron features fixed in the program file itself. The hosting service on a
// Mac only trusts an app with these states. Cookie encryption must stay on, or
// saved sessions become unreadable. file:// gets no extra access, so the app's
// own pages load through app-protocol.cjs. verify-package.cjs reads all eight
// back and stops if a new Electron adds one nobody has decided on.
const fuses = Object.freeze({
  runAsNode: false, enableCookieEncryption: true,
  enableNodeOptionsEnvironmentVariable: false, enableNodeCliInspectArguments: false,
  onlyLoadAppFromAsar: true, enableEmbeddedAsarIntegrityValidation: true,
  loadBrowserProcessSpecificV8Snapshot: false, grantFileProtocolExtraPrivileges: false,
})

const macApp = p => (p.arch === 'arm64' ? 'mac-arm64/' : 'mac/')+p.appName+'.app'
const packagedResources = p => join(p.output,
  p.platform === 'darwin' ? macApp(p)+'/Contents/Resources' : resourceFolders[p.target])

// Read back what the packaged app will actually see, not what was configured.
function verifyStamp(p, metadata) {
  if (metadata.productName !== p.identity.name || stampedIdentity(p.platform,metadata) !== p.identity) {
    throw Error('The packaged app has the wrong identity stamp')
  }
  if (metadata.version !== p.version || metadata.azarisOfficialRelease !== p.autoUpdate ||
      metadata.azarisCloudTarget !== p.cloudTarget ||
      cloudTarget({isPackaged:true, loadPackage:() => metadata}).name !== p.cloudTarget) {
    throw Error('The packaged app has the wrong release or Cloud stamp')
  }
}

async function digest(file, algorithm, format) {
  const hash = createHash(algorithm)
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  return hash.digest(format)
}

async function fileInfo(file, expected, algorithm, format) {
  const size = statSync(file).size
  if (!size || basename(file) !== expected) throw Error('Wrong or empty desktop artifact')
  return {size, hash:await digest(file, algorithm, format)}
}

async function installerMetadata(p, file) {
  if (!p.official) throw Error('Cannot list a preview for download')
  const {size, hash} = await fileInfo(file, p.installer, 'sha256', 'hex')
  return {[p.target]:{version:p.version, bytes:size, sha256:hash}}
}

// Only the signed ZIP belongs in the updater feed. The DMG changes when
// stapled and is distributed separately through the download page.
async function updateFile(p, file) {
  if (!p.autoUpdate) throw Error('No update feed for this target')
  const url = p.stem+'.zip'
  const {size, hash} = await fileInfo(file, url, 'sha512', 'base64')
  return {url, sha512:hash, size}
}

module.exports = {usage, sources, fuses, macApp, macAccess, requireMacAccess, configuredParts, presentFiles, configuration, plan, packagedResources, verifyStamp, installerMetadata, updateFile, digest}
