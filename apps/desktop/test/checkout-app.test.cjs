const {test} = require('node:test')
const assert = require('node:assert/strict')
const {execFileSync} = require('node:child_process')
const {copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} = require('node:fs')
const {tmpdir} = require('node:os')
const {join} = require('node:path')
const {checkoutApp} = require('../checkout-app.cjs')

const mac = {skip:process.platform !== 'darwin' && 'macOS only'}
const id = 'ai.azaris.test.checkout'

// A stand-in for Electron: a real program, since codesign reads it.
function setup(t) {
  const root = mkdtempSync(join(tmpdir(),'azaris-checkout-'))
  t.after(() => rmSync(root,{recursive:true,force:true}))
  const electron = join(root,'Electron.app'), plist = join(electron,'Contents/Info.plist')
  mkdirSync(join(electron,'Contents/MacOS'),{recursive:true})
  copyFileSync('/usr/bin/true',join(electron,'Contents/MacOS/Electron'))
  writeFileSync(plist,'{"CFBundleExecutable":"Electron","CFBundleIdentifier":"com.github.Electron","CFBundlePackageType":"APPL"}')
  execFileSync('/usr/bin/plutil',['-convert','xml1',plist])
  const calls = []
  // Everything but telling macOS about the app, which would outlive the test.
  const run = (program,...rest) => {
    calls.push(program.split('/').at(-1))
    if (!program.endsWith('lsregister')) return execFileSync(program,...rest)
  }
  const make = more => checkoutApp({electron,version:'1.0.0',scheme:'azaris-test',folder:join(root,'run'),id,run,...more})
  return {root,electron,calls,make}
}

test('the copy opens sign-in links and still counts as a source checkout',mac,t => {
  const {root,electron,make} = setup(t)
  const before = readFileSync(join(electron,'Contents/Info.plist'))
  const program = make()
  assert.equal(program,join(root,'run/Azaris.app/Contents/MacOS/Electron'))
  const read = file => JSON.parse(execFileSync('/usr/bin/plutil',['-convert','json','-o','-',file],{encoding:'utf8'}))
  const info = read(join(root,'run/Azaris.app/Contents/Info.plist'))
  assert.equal(info.CFBundleIdentifier,id)
  assert.equal(info.CFBundleExecutable,'Electron')
  assert.deepEqual(info.CFBundleURLTypes.flatMap(type => type.CFBundleURLSchemes),['azaris-test'])
  execFileSync('/usr/bin/codesign',['--verify','--strict',join(root,'run/Azaris.app')],{stdio:'pipe'})
  assert.deepEqual(readFileSync(join(electron,'Contents/Info.plist')),before)
})

test('the copy is made once, and again for another Electron or after a stopped attempt',mac,t => {
  const {root,calls,make} = setup(t)
  make()
  calls.length = 0
  make()
  assert.deepEqual(calls,[])
  make({version:'1.0.1'})
  assert.equal(calls.filter(name => name === 'codesign').length,1)
  assert.throws(() => make({version:'1.0.2',run(program,...rest) {
    if (program.endsWith('codesign')) throw Error('stopped')
    return execFileSync(program,...rest)
  }}),/stopped/)
  calls.length = 0
  const program = make({version:'1.0.1'})
  assert.equal(calls.filter(name => name === 'codesign').length,1)
  assert.ok(existsSync(program) && !existsSync(join(root,'run/draft.app')))
})
