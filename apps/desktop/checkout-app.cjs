// The Mac app that `make desktop` runs. macOS hands a link only to an app whose
// Info.plist names its scheme, and Electron's own does not, so a browser could
// never return a sign-in to a source checkout. This is a copy of the installed
// Electron with that one entry added. It still runs as a source checkout: its
// program file keeps the name Electron, which is what app.isPackaged reads.
'use strict'
const {execFileSync} = require('node:child_process')
const {createHash} = require('node:crypto')
const {existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync} = require('node:fs')
const {join} = require('node:path')

// Not the preview's ID. macOS would take the two for one app.
const appId = 'ai.azaris.community.checkout'
const place = join(__dirname,'dist/run')
const lsregister = '/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister'

/** Makes the copy, or keeps the one that matches, and returns its program file. */
function checkoutApp({electron, version, scheme, folder = place, id = appId, run = execFileSync}) {
  const bundle = join(folder,'Azaris.app'), program = join(bundle,'Contents/MacOS/Electron'), stamp = join(folder,'made-from')
  const made = createHash('sha256').update(JSON.stringify([version,scheme,id,readFileSync(__filename,'utf8')])).digest('hex')
  if (existsSync(program) && existsSync(stamp) && readFileSync(stamp,'utf8') === made) return program
  const draft = join(folder,'draft.app')
  mkdirSync(folder,{recursive:true})
  for (const old of [stamp,draft]) rmSync(old,{recursive:true,force:true})
  // -c shares the disk space with the original where the disk can.
  run('/bin/cp',['-cR',electron,draft])
  const plist = join(draft,'Contents/Info.plist')
  run('/usr/bin/plutil',['-replace','CFBundleIdentifier','-string',id,plist])
  run('/usr/bin/plutil',['-replace','CFBundleURLTypes','-json',
    JSON.stringify([{CFBundleURLName:'Azaris sign-in',CFBundleURLSchemes:[scheme]}]),plist])
  // macOS remembers permissions by signature, and this one covers the new entry.
  run('/usr/bin/codesign',['--force','--sign','-','--identifier',id,draft],{stdio:'pipe'})
  rmSync(bundle,{recursive:true,force:true})
  renameSync(draft,bundle)
  // Opening the app tells macOS about it too, but not always before a sign-in.
  try { run(lsregister,['-f',bundle],{stdio:'ignore'}) } catch {}
  writeFileSync(stamp,made)
  return program
}

module.exports = {checkoutApp}
