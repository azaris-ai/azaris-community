// Read back a packaged app before anyone installs it. A wrong name here signs
// people out or sends their sign-in links to another app, so check what
// electron-builder wrote, not what the configuration asked for.
'use strict'
const {execFileSync} = require('node:child_process')
const {existsSync, readFileSync} = require('node:fs')
const {join, normalize} = require('node:path')
const {fuses, macAccess, macApp, packagedResources, requireMacAccess, sources, usage, verifyStamp} = require('./packaging.cjs')
const {parseFeedConfig} = require('./updater.cjs')

const readPlist = file => JSON.parse(execFileSync('plutil',['-convert','json','-o','-',file],{encoding:'utf8'}))

function verifyPlist(p, plist) {
  const schemes = (plist.CFBundleURLTypes ?? []).flatMap(type => type.CFBundleURLSchemes ?? [])
  const wrong = Object.entries({
    CFBundleIdentifier:[plist.CFBundleIdentifier,p.identity.appId],
    CFBundleName:[plist.CFBundleName,p.identity.bundle],
    CFBundleDisplayName:[plist.CFBundleDisplayName,p.identity.bundle],
    CFBundleExecutable:[plist.CFBundleExecutable,p.identity.bundle],
    CFBundleShortVersionString:[plist.CFBundleShortVersionString,p.bundleVersion],
    CFBundleVersion:[plist.CFBundleVersion,p.bundleVersion],
    ...Object.fromEntries(Object.entries(usage).map(([key,text]) => [key,[plist[key],text]])),
    ElectronSquirrelPreventDowngrades:[plist.ElectronSquirrelPreventDowngrades ?? false,p.autoUpdate],
    'URL scheme':[schemes.join(),p.identity.scheme],
  }).filter(([,[got,want]]) => got !== want)
  if (wrong.length) throw Error('The packaged app has the wrong '+wrong.map(([name,[got,want]]) => name+' ('+got+', expected '+want+')').join(', '))
}

function verifyFeed(p, text) {
  const feed = text == null ? null : parseFeedConfig(text)
  if (p.feed ? feed?.provider !== 'generic' || feed.url !== p.feed : feed) throw Error('The packaged app has the wrong update feed')
}

// Position of each fuse in Electron's list. '1' is on and '0' is off.
const fuseOrder = ['runAsNode','enableCookieEncryption','enableNodeOptionsEnvironmentVariable','enableNodeCliInspectArguments',
  'enableEmbeddedAsarIntegrityValidation','onlyLoadAppFromAsar','loadBrowserProcessSpecificV8Snapshot','grantFileProtocolExtraPrivileges']
// Electron 44's ninth fuse, WasmTrapHandlers. electron-builder can't set it, so it keeps Electron's default.
const untouched = new Map([[8,'1']])

function verifyFuses({version, ...wire}) {
  const wrong = fuseOrder.filter((name,i) => String.fromCharCode(wire[i]) !== (fuses[name] ? '1' : '0'))
  for (const [i,state] of Object.entries(wire).slice(fuseOrder.length)) {
    if (untouched.get(Number(i)) !== String.fromCharCode(state)) wrong.push('unreviewed fuse '+i)
  }
  if (version !== '1' || wrong.length) throw Error('The packaged app has the wrong Electron fuses: '+wrong.join(', '))
}

function executable(p) {
  if (p.platform === 'darwin') return join(__dirname,p.output,macApp(p))
  // Linux names the program after the npm package.
  const name = p.platform === 'win32' ? p.appName+'.exe' : require('./package.json').name
  return join(__dirname,packagedResources(p),'..',name)
}

// Where crash reports go. An official Mac build has the address it was given,
// and any other build has none.
const reportAddress = /https:\/\/[0-9a-f]{16,}@[\w.-]+\/\d+/g
function verifyReports(p, code, given = process.env.AZARIS_REPORTS_DSN) {
  const found = [...new Set(code.match(reportAddress) ?? [])]
  if (p.identity.telemetry ? found.length !== 1 || found[0] !== given : found.length) {
    throw Error(p.identity.telemetry ? 'The packaged app has no crash report address, or the wrong one' : 'Only an official Mac build may have a crash report address')
  }
}

const pickerFiles = ['index.html','picker.js','preload.cjs','style.css'].map(file => 'picker/'+file)

async function verifyPackage(p) {
  const resources = join(__dirname,packagedResources(p))
  const {extractFile, listPackage} = require('@electron/asar')
  const archive = join(resources,'app.asar')
  verifyStamp(p,JSON.parse(extractFile(archive,'package.json')))
  // Unchanged, above all identity.cjs, which decides every name at run time, and
  // the welcome screen's preload.
  for (const file of [...sources,...pickerFiles]) {
    if (!extractFile(archive,normalize(file)).equals(readFileSync(join(__dirname,file)))) throw Error('The packaged '+file+' differs from this checkout')
  }
  const feed = join(resources,'app-update.yml')
  verifyFeed(p,existsSync(feed) ? readFileSync(feed,'utf8') : null)
  verifyFuses(await require('@electron/fuses').getCurrentFuseWire(executable(p)))
  const packed = new Set(listPackage(archive).map(file => 'Resources/app.asar'+file.replaceAll('\\','/')))
  const outside = files => files.some(file => existsSync(join(resources,file)))
  if (p.platform !== 'darwin') {
    if ([...packed].some(file => file.startsWith('Resources/app.asar/dist/mac')) || outside(['azaris-helper','host'])) {
      throw Error('Mac code is in a build for another system')
    }
    return
  }
  // Another copy's service would answer this one, so only the official app has any of it.
  if (!p.official && outside(['host','../Library/LaunchDaemons','../Library/LaunchAgents'])) {
    throw Error('Only an official build may run agents on this Mac')
  }
  const contents = join(resources,'..')
  verifyPlist(p,readPlist(join(contents,'Info.plist')))
  const present = macAccess(p.arch).filter(file => packed.has(file) || existsSync(join(contents,normalize(file))))
  requireMacAccess(p,present)
  // Every Mac build offers Mac access. Only an official one can also run agents.
  for (const file of ['Resources/app.asar/dist/mac/main.js','Resources/azaris-helper']) {
    if (!present.includes(file)) throw Error('The packaged app has no '+file)
  }
  verifyReports(p,extractFile(archive,normalize('dist/mac/main.js')).toString('utf8'))
}

module.exports = {verifyPackage, verifyPlist, verifyFeed, verifyFuses, verifyReports}
