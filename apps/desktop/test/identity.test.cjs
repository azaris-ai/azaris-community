'use strict'
const {test} = require('node:test')
const assert = require('node:assert/strict')
const {readFileSync, readdirSync} = require('node:fs')
const {join} = require('node:path')
const {resolveIdentity, stampedIdentity, applyIdentity} = require('../identity.cjs')
const {configuration, plan, sources, usage, verifyStamp} = require('../packaging.cjs')
const {verifyPlist, verifyFeed} = require('../verify-package.cjs')
const {version} = require('../package.json')

const desktop = join(__dirname,'..')
const community = {
  official:false, appId:'ai.azaris.community', name:'Azaris Community', scheme:'azaris-community',
  partitions:{production:'persist:community-cloud-prod', beta:'persist:community-cloud-beta'},
  signin:{prefix:'community_', codePrefix:'community_', minutes:10}, feed:null, telemetry:false,
}
// Changing any value here signs people out or un-pairs their Mac.
const expected = {
  official:{
    official:true, appId:'ai.azaris.desktop', bundle:'Azaris Desktop', name:'Azaris', scheme:'azaris-desktop',
    partitions:{production:'persist:azaris-web', beta:'persist:community-cloud-beta'},
    signin:{prefix:'', codePrefix:'p1_', minutes:15}, nativeHost:'ai.azaris.desktop',
    extension:{id:'ipcfglfcahonhhlpimbaegjncjgiieag', url:'https://chromewebstore.google.com/detail/ipcfglfcahonhhlpimbaegjncjgiieag'},
    feed:'https://azaris-downloads.t3.tigrisfiles.io/desktop/updates',
    nightlyFeed:'https://azaris-nightly.t3.tigrisfiles.io/updates', telemetry:true,
  },
  mac:{...community, bundle:'Azaris Preview', nativeHost:'ai.azaris.community',
    extension:{id:'iojllhapadedncgnbjpphmeinjlbeppb', url:null}},
  other:{...community, bundle:'Azaris', nativeHost:null, extension:null},
}
const builds = [
  ['release','darwin','arm64','official'], ['release','darwin','x64','official'],
  ['preview','darwin','arm64','mac'], ['preview','darwin','x64','mac'], ['signed-preview','darwin','arm64','mac'],
  ['release','win32','x64','other'], ['preview','win32','x64','other'],
  ['release','linux','x64','other'], ['preview','linux','x64','other'],
]

test('every build gets exactly the names in this table',() => {
  for (const [mode,platform,arch,name] of builds) {
    const want = expected[name]
    const config = configuration(mode,platform,arch)
    const resolved = resolveIdentity({isPackaged:true, platform, loadPackage:() => ({version,...config.extraMetadata})})
    assert.deepEqual(resolved,want,mode+' '+platform)
    assert.equal(config.appId,want.appId)
    assert.equal(config.productName,want.bundle)
    assert.equal(config.extraMetadata.productName,want.name)
    assert.deepEqual(config.protocols.map(p => p.schemes),[[want.scheme]])
    assert.equal(plan(mode,platform,arch,version).feed,want.feed)
  }
})

test('only the exact stamp in a packaged Mac app is official',() => {
  const read = pkg => resolveIdentity({isPackaged:true, platform:'darwin', loadPackage:() => pkg})
  for (const pkg of [undefined,null,[],{},'true',{azarisOfficialRelease:'true'},{azarisOfficialRelease:1},
    {azarisOfficialRelease:new Boolean(true)},Object.create({azarisOfficialRelease:true}),
    {name:'azaris-desktop',productName:'Azaris'}]) assert.deepEqual(read(pkg),expected.mac)
  assert.deepEqual(resolveIdentity({isPackaged:true, platform:'darwin', loadPackage() { throw Error('unreadable') }}),expected.mac)
  for (const platform of ['win32','linux']) {
    assert.deepEqual(resolveIdentity({isPackaged:true, platform, loadPackage:() => ({azarisOfficialRelease:true})}),expected.other)
  }
  // A checkout never even reads it.
  for (const isPackaged of [false,undefined,1]) {
    assert.deepEqual(resolveIdentity({isPackaged, platform:'darwin', loadPackage:() => assert.fail('read package.json')}),expected.mac)
  }
  assert.equal(require('../package.json').productName,community.name,'a checkout keeps the Community data folder')
  assert.throws(() => { stampedIdentity('darwin',{azarisOfficialRelease:true}).name = 'x' },TypeError)
})

test('identity is applied before anything can fix the data folder',() => {
  const calls = []
  const app = {name:'Azaris Community', isPackaged:true, setName:name => calls.push(['name',name]), setAppUserModelId:id => calls.push(['id',id])}
  applyIdentity(app,expected.mac,'darwin')
  assert.deepEqual(calls,[])
  applyIdentity(app,expected.official,'darwin')
  applyIdentity(app,expected.other,'win32')
  applyIdentity({...app, isPackaged:false},expected.other,'win32')
  assert.deepEqual(calls,[['name','Azaris'],['id','ai.azaris.community']])
  const main = readFileSync(join(desktop,'main.cjs'),'utf8')
  const applied = main.indexOf('applyIdentity(app')
  for (const later of ['getPath','fromPartition','requestSingleInstanceLock','updater.cjs','cloud-target.cjs']) {
    assert.ok(main.indexOf(later) > applied,later)
  }
})

test('names live in identity.cjs only, and nothing outside the app can choose them',() => {
  for (const file of readdirSync(desktop).filter(name => name.endsWith('.cjs'))) {
    const text = readFileSync(join(desktop,file),'utf8')
    if (file === 'identity.cjs') assert.doesNotMatch(text,/process\.|argv|env\b/)
    else assert.doesNotMatch(text,/'(azaris-(desktop|community)|persist:(azaris|community-cloud).*|ai\.azaris\.(desktop|community))'/,file)
  }
})

test('the packaged app contains every file the main process loads',() => {
  const {files} = configuration('preview','darwin','arm64')
  const seen = new Set()
  const visit = file => {
    if (seen.has(file)) return
    seen.add(file)
    const text = readFileSync(join(desktop,file),'utf8')
    for (const [,name] of text.matchAll(/require\((?:join\(__dirname,)?'(?:\.\/)?([\w-]+\.cjs)'/g)) visit(name)
  }
  visit('main.cjs')
  visit('workspace-preload.cjs') // named, not required
  visit('cloud-preload.cjs')
  assert.ok(seen.has('cloud.cjs') && seen.has('identity.cjs'))
  for (const file of seen) assert.ok(files.includes(file),file+' is not packaged')
  assert.deepEqual([...seen].sort(),[...sources].sort())
})

test('reading back a packaged app rejects any wrong name',() => {
  for (const [mode,platform,arch] of builds) {
    const p = plan(mode,platform,arch,version)
    const metadata = {version,...configuration(mode,platform,arch).extraMetadata}
    verifyStamp(p,metadata)
    for (const productName of ['Azaris Desktop',p.identity.official ? 'Azaris Community' : 'Azaris',undefined]) {
      assert.throws(() => verifyStamp(p,{...metadata,productName}),/wrong identity/)
    }
    if (platform !== 'darwin') continue
    assert.throws(() => verifyStamp(p,{...metadata,azarisOfficialRelease:!p.identity.official}),/wrong/)
    const plist = {
      CFBundleIdentifier:p.identity.appId, CFBundleName:p.appName, CFBundleDisplayName:p.appName, CFBundleExecutable:p.appName,
      CFBundleShortVersionString:version, CFBundleVersion:version, ...usage, CFBundleURLTypes:[{CFBundleURLSchemes:[p.identity.scheme]}],
      ...(p.autoUpdate ? {ElectronSquirrelPreventDowngrades:true} : {}),
    }
    verifyPlist(p,plist)
    assert.throws(() => verifyPlist(p,{...plist,ElectronSquirrelPreventDowngrades:!p.autoUpdate}),/Downgrades/)
    for (const key of Object.keys(plist)) assert.throws(() => verifyPlist(p,{...plist,[key]:undefined}),RegExp(key === 'CFBundleURLTypes' ? 'URL scheme' : key))
    assert.throws(() => verifyPlist(p,{...plist,CFBundleURLTypes:[{CFBundleURLSchemes:['azaris-desktop','azaris-community']}]}),/URL scheme/)
    const yml = feed => 'provider: generic\nurl: '+feed+'\n'
    if (p.feed) {
      verifyFeed(p,yml(p.feed))
      for (const text of [null,'',yml(p.feed+'x'),yml(p.feed).replace('generic','github')]) assert.throws(() => verifyFeed(p,text),/update feed/)
    } else {
      verifyFeed(p,null)
      assert.throws(() => verifyFeed(p,yml('https://example.org')),/update feed/)
    }
  }
})
