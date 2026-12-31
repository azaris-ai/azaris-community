const assert = require('node:assert/strict')
const test = require('node:test')
const {createHash} = require('node:crypto')
const {existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync} = require('node:fs')
const {tmpdir} = require('node:os')
const {join} = require('node:path')
const {configuration, configuredParts, macAccess, plan, packagedResources, presentFiles, requireMacAccess, installerMetadata, updateFile, usage} = require('../packaging.cjs')
const {writeReviewBundle} = require('../review-bundle.cjs')
const {joinUpdates} = require('../update-manifest.cjs')
const {verifyReports} = require('../verify-package.cjs')
const {eligibility, FEED} = require('../updater.cjs')
const {version} = require('../package.json')

const targets = [
  ['darwin','arm64','mac-arm64','dmg'], ['darwin','x64','mac-x64','dmg'],
  ['win32','x64','win-x64','exe'], ['linux','x64','linux-x64','AppImage'],
]
test('app bundles never take a name another Azaris app already uses',() => {
  for (const mode of ['preview','signed-preview','release']) {
    const p = plan(mode,'darwin','arm64',version)
    const c = configuration(mode,'darwin','arm64')
    // /Applications/Azaris.app is the App Store app.
    assert.equal(c.productName,mode === 'release' ? 'Azaris Desktop' : 'Azaris Preview')
    assert.equal(packagedResources(p),join(p.output,'mac-arm64',c.productName+'.app','Contents/Resources'))
  }
  assert.equal(configuration('preview','win32','x64').productName,'Azaris')
  // app.name still names the data folder and keychain item.
  assert.equal(require('../package.json').productName,'Azaris Community')
})

for (const [platform,arch,target,ext] of targets) {
  test(target+' previews never opt into updates or download listings',async () => {
    for (const mode of platform === 'darwin' ? ['signed-preview','preview'] : ['preview']) {
      const p = plan(mode,platform,arch,version)
      const config = configuration(mode,platform,arch)
      assert.equal(config.publish,null)
      assert.equal(config.extraMetadata.azarisOfficialRelease,false)
      assert.equal(config.mac.notarize,false)
      assert.equal(config.forceCodeSigning,mode === 'signed-preview')
      assert.equal(p.installer,'Azaris-'+version+'-'+target+'-'+mode+'.'+ext)
      await assert.rejects(installerMetadata(p,'unused'),/preview/)
      await assert.rejects(updateFile(p,'unused'),/No update feed/)
    }
  })

  test(target+' release metadata matches the final bytes and updater contract',async t => {
    const dir = mkdtempSync(join(tmpdir(),'desktop-test-'))
    t.after(() => rmSync(dir,{recursive:true,force:true}))
    const config = configuration('release',platform,arch)
    const p = plan('release',platform,arch,version)
    assert.equal(p.installer,'Azaris-'+version+'-'+target+'.'+ext)
    assert.equal(config.forceCodeSigning,platform !== 'linux')
    assert.equal(config.extraMetadata.azarisOfficialRelease,platform === 'darwin')
    assert.ok(config.files.includes('updater.cjs'))
    const installer = join(dir,p.installer)
    writeFileSync(installer,'')
    await assert.rejects(installerMetadata(p,installer),/empty/)
    writeFileSync(installer,'release')
    assert.deepEqual(await installerMetadata(p,installer),{[target]:{
      version,bytes:7,sha256:createHash('sha256').update('release').digest('hex'),
    }})
    // Linux would otherwise look for the Mac's icon, which only a Mac makes, and wear Electron's.
    if (platform === 'linux') assert.equal(config.linux.icon,'dist/resources/icon.png')
    if (platform === 'linux') assert.deepEqual(config.linux.executableArgs,[])
    if (platform !== 'darwin') {
      assert.equal(config.publish,null)
      await assert.rejects(updateFile(p,installer),/No update feed/)
      return
    }
    assert.equal(config.publish.url,FEED)
    assert.equal(config.mac.notarize,true)
    assert.deepEqual(config.mac.target,['dmg','zip'])
    assert.ok(eligibility({isPackaged:true,platform,arch,version,pkg:config.extraMetadata,
      feedConfigText:'provider: generic\nurl: '+config.publish.url+'\n'}).ok)
    await assert.rejects(updateFile(p,installer),/Wrong/)
    const zip = join(dir,p.stem+'.zip')
    writeFileSync(zip,'update')
    assert.deepEqual(await updateFile(p,zip),{url:p.stem+'.zip',size:6,sha512:createHash('sha512').update('update').digest('base64')})
  })
}
test('no cross-architecture or prerelease fallback',() => {
  assert.throws(() => plan('release','linux','arm64',version))
  assert.throws(() => plan('release','darwin','x64','0.1.0-rc1'))
  const nightly = plan('release','darwin','x64','0.9.0-nightly.41')
  assert.equal(nightly.installer,'Azaris-0.9.0-nightly.41-mac-x64.dmg')
  assert.equal(nightly.bundleVersion,'0.9.0','macOS refuses an update whose version is not three numbers')
  assert.throws(() => plan('signed-preview','win32','x64',version))
  assert.throws(() => plan('production','darwin','arm64',version))
})

// The source-only checks have no Electron install. Native packaging CI runs
// this contract against the actual updater shipped in the app.
let installed = true
try { require.resolve('electron-updater') } catch { installed = false }
test('the pinned updater picks each Mac its own ZIP from the one manifest', {skip:!installed}, async t => {
  const {parseUpdateInfo, resolveFiles, findFile} = require('electron-updater/out/providers/Provider')
  const {MacUpdater} = require('electron-updater/out/MacUpdater')
  const {folder,bundles} = await macBundles(t)
  const text = readFileSync(await joinUpdates({...bundles, output:join(folder,'feed')}),'utf8')
  assert.equal(text.split('\n')[0],'version: '+version)
  const parsed = parseUpdateInfo(text,'latest-mac.yml',FEED+'/latest-mac.yml')
  assert.equal(parsed.version,version)
  assert.equal(parsed.stagingPercentage,undefined)
  const files = resolveFiles(parsed,new URL(FEED+'/'))
  for (const arch of ['arm64','x64']) {
    const zip = findFile(MacUpdater.filterFilesForArch(files,arch === 'arm64'),'zip',['pkg','dmg'])
    const name = 'Azaris-'+version+'-mac-'+arch+'.zip'
    assert.equal(zip.url.href,FEED+'/'+name)
    assert.equal(zip.info.sha512,createHash('sha512').update(readFileSync(join(folder,'feed',name))).digest('base64'))
    assert.equal(zip.info.size,readFileSync(join(folder,'feed',name)).length)
  }
})

// The review bundles of both Mac builds, from stand-in files.
async function macBundles(t, commits = {}) {
  const folder = mkdtempSync(join(tmpdir(),'mac-updates-'))
  t.after(() => rmSync(folder,{recursive:true,force:true}))
  const bundles = {}
  for (const arch of ['arm64','x64']) {
    const p = plan('release','darwin',arch,version), dir = join(folder,arch)
    mkdirSync(dir)
    for (const name of [p.installer,p.stem+'.zip',p.stem+'.zip.blockmap']) writeFileSync(join(dir,name),name)
    bundles[arch] = await writeReviewBundle(p,dir,commits[arch] ?? 'a'.repeat(40))
  }
  return {folder,bundles}
}

test('one update manifest needs both reviewed Mac builds of the same commit',async t => {
  const {folder,bundles} = await macBundles(t)
  const join2 = (options,name = 'out') => joinUpdates({...bundles,output:join(folder,name),...options})
  await assert.rejects(join2({x64:bundles.arm64}),/x64 Mac build/)
  await assert.rejects(join2({arm64:bundles.x64,x64:bundles.arm64}),/arm64 Mac build/)
  assert.equal(existsSync(join(folder,'out')),false)
  const text = readFileSync(await join2({}),'utf8')
  assert.doesNotMatch(text,/staging/)
  assert.deepEqual(readdirSync(join(folder,'out')).sort(),['arm64','x64'].flatMap(arch => ['','.blockmap'].map(end => 'Azaris-'+version+'-mac-'+arch+'.zip'+end)).concat('latest-mac.yml').sort())
  await assert.rejects(join2({}),/EEXIST/)
  writeFileSync(join(bundles.x64,'updates','Azaris-'+version+'-mac-x64.zip'),'swapped')
  await assert.rejects(join2({},'other'),/not the file that was reviewed/)
  const mixed = await macBundles(t,{x64:'b'.repeat(40)})
  await assert.rejects(joinUpdates({...mixed.bundles,output:join(mixed.folder,'out')}),/same release/)
})

for (const [platform, arch, target] of targets) {
  test(target+' review records exactly the final payload and source', async t => {
    const dir = mkdtempSync(join(tmpdir(),'review-'))
    t.after(() => rmSync(dir,{recursive:true,force:true}))
    const p = plan('release', platform, arch, version)
    const sha = 'a'.repeat(40)
    await assert.rejects(writeReviewBundle(plan('preview',platform,arch,version), dir, sha), /official/)
    await assert.rejects(writeReviewBundle(p, dir, 'main'), /commit/)
    const names = [p.installer]
    if (platform === 'linux') names.push(p.installer+'.asc')
    if (p.autoUpdate) names.push(p.stem+'.zip',p.stem+'.zip.blockmap')
    for (const name of names) writeFileSync(join(dir,name),name)
    const review = await writeReviewBundle(p,dir,sha)
    const read = name => JSON.parse(readFileSync(join(review,name),'utf8'))
    const source = read('source.json')
    assert.equal(source.commit,sha)
    assert.equal(source.version, version)
    assert.equal(source.target,target)
    assert.equal(Object.keys(source.sha256).length,names.length)
    for (const [file,hash] of Object.entries(source.sha256)) {
      assert.equal(hash,createHash('sha256').update(readFileSync(join(review,file))).digest('hex'))
    }
    const entry = read('community-releases.json')[target]
    assert.equal(entry.sha256,source.sha256['releases/'+version+'/'+p.installer])
    assert.equal(entry.bytes,p.installer.length)
    await assert.rejects(writeReviewBundle(p,dir,sha), /EEXIST/)
  })
}

test('an incomplete release never gets a download catalog',async t => {
  const dir = mkdtempSync(join(tmpdir(),'incomplete-'))
  t.after(() => rmSync(dir,{recursive:true,force:true}))
  const p = plan('release','linux','x64',version)
  writeFileSync(join(dir,p.installer),'fake')
  await assert.rejects(writeReviewBundle(p,dir,'f'.repeat(40)),/ENOENT/)
  assert.equal(existsSync(join(dir,'review','community-releases.json')),false)
})

test('an official Mac release is blocked until every part of Mac access is really there',() => {
  for (const arch of ['arm64','x64']) {
    const p = plan('release','darwin',arch,version)
    const parts = configuredParts(configuration('release','darwin',arch))
    const all = macAccess(arch)
    assert.equal(all.some(file => file.startsWith('Resources/host/')),arch === 'arm64')
    // Everything is configured, so what counts is what the build made.
    assert.deepEqual(presentFiles(p,parts,{exists:() => true}),all)
    requireMacAccess(p,all)
    assert.throws(() => requireMacAccess(p,presentFiles(p,parts,{exists:() => false})),/blocked until Mac access is included/)
    for (const part of all) {
      assert.throws(() => requireMacAccess(p,all.filter(path => path !== part)),RegExp(part.split('/').at(-1)))
      const lost = path => !part.endsWith('/'+path.split('/').slice(-2).join('/')) && !part.endsWith('/'+path.split('/').at(-1))
      assert.throws(() => requireMacAccess(p,presentFiles(p,parts,{exists:lost})),RegExp(part.split('/').at(-1)))
    }
    // Before the build, the script that makes a part stands for it, and the files
    // in the source have to be there already.
    const asked = []
    presentFiles(p,parts,{built:false,exists:path => { asked.push(path); return true }})
    assert.ok(asked.includes('mac/scripts/build.mjs') && asked.includes('mac/resources/host/ai.azaris.host.daemon.plist'))
    assert.equal(asked.includes('mac/scripts/build-host.mjs'),arch === 'arm64')
    assert.ok(!asked.some(path => path.startsWith('dist')))
  }
  // A part that isn't configured doesn't count, whatever is on disk. Nor does a look-alike.
  const p = plan('release','darwin','x64',version)
  const parts = configuredParts(configuration('release','darwin','x64'))
  const helper = parts.find(({to}) => to === 'Resources/azaris-helper')
  helper.to = 'Resources/azaris-helper-old'
  assert.throws(() => requireMacAccess(p,presentFiles(p,parts,{exists:() => true})),/Missing: Resources\/azaris-helper$/)
  for (const [platform,arch] of targets) for (const mode of ['preview','release']) {
    if (platform === 'darwin' && mode === 'release') continue
    configuration(mode,platform,arch).beforePack()
  }
  configuration('signed-preview','darwin','arm64').beforePack()
})

test('packing an official Mac release checks the disk once more',t => {
  // A checkout where the host payload was never built, whatever else it has.
  const config = configuration('release','darwin','arm64')
  if (existsSync(join(__dirname,'../dist-host/arm64/azarisd'))) return t.skip('the host payload is built here')
  assert.throws(() => config.beforePack(),/blocked until Mac access is included.*azarisd/)
})

test('only official Mac builds carry anything for running agents',() => {
  for (const [platform,arch] of targets) for (const mode of ['preview','release']) {
    const config = configuration(mode,platform,arch), official = platform === 'darwin' && mode === 'release'
    assert.deepEqual((config.extraFiles ?? []).map(({to}) => to),
      official ? ['Library/LaunchDaemons/ai.azaris.host.daemon.plist','Library/LaunchAgents/ai.azaris.desktop.agent.plist'] : [])
    assert.equal(config.extraResources.some(({to}) => to === 'host'),official && arch === 'arm64')
    // limactl keeps the signature that lets it run a virtual machine.
    const [skip] = config.mac.signIgnore ?? []
    assert.equal(Boolean(skip),official)
    if (skip) assert.match('/tmp/Azaris Desktop.app/Contents/Resources/host/lima/bin/limactl',RegExp(skip))
  }
  assert.equal(configuration('signed-preview','darwin','arm64').extraFiles,undefined)
})

test('only an official Mac build has an address for crash reports, and the one it was given',() => {
  const address = ['https:/','0123456789abcdef0123456789abcdef@reports.example.org','42'].join('/')
  const other = address.replace('/42','/43')
  const release = plan('release','darwin','arm64',version), preview = plan('preview','darwin','arm64',version)
  verifyReports(release,'var dsn = "'+address+'";',address)
  verifyReports(preview,'var dsn = "";',undefined)
  verifyReports(preview,'var dsn = "";',address)
  for (const [p,code,given] of [[release,'""',address],[release,'"'+other+'"',address],[release,'"'+address+'" "'+other+'"',address],
    [release,'"'+address+'"',undefined],[preview,'"'+address+'"',address]]) assert.throws(() => verifyReports(p,code,given),/crash report address/)
})

test('the Mac release command stops before signing, git or the build when a part is missing',{skip:process.platform !== 'darwin'},t => {
  const p = plan('release','darwin',process.arch,version)
  const missing = macAccess(p.arch).length !== presentFiles(p,configuredParts(configuration('release','darwin',p.arch)),{built:false}).length
  if (!missing) return t.skip('every part is in this checkout')
  const {status,stderr} = require('node:child_process').spawnSync(process.execPath,
    [join(__dirname,'../package-signed.cjs'),'release'],{encoding:'utf8',env:{PATH:''}})
  assert.equal(status,1)
  assert.match(stderr,/^Official Mac releases are blocked until Mac access is included/)
})

test('every Mac build can ask for what Mac access needs, and signed builds add nothing else',() => {
  const keys = file => [...readFileSync(join(__dirname,'..',file),'utf8').matchAll(/<key>com\.apple\.security\.([^<]+)<\/key>\s*<true\/>/g)].map(match => match[1])
  const permissions = ['device.audio-input','personal-information.calendars','personal-information.addressbook','automation.apple-events']
  for (const mode of ['preview','signed-preview','release']) {
    const {mac} = configuration(mode,'darwin','arm64')
    assert.equal(mac.hardenedRuntime,true)
    assert.equal(mac.entitlements,mode === 'preview' ? 'entitlements.preview.plist' : 'entitlements.mac.plist')
    assert.equal(mac.entitlementsInherit,mac.entitlements) // The helper that records needs it too.
    assert.match(mac.extendInfo.NSMicrophoneUsageDescription,/^Azaris uses the microphone/)
    const {ElectronSquirrelPreventDowngrades, ...text} = mac.extendInfo
    assert.equal(ElectronSquirrelPreventDowngrades,mode === 'release' ? true : undefined)
    assert.deepEqual(text,usage)
    for (const sentence of Object.values(text)) assert.match(sentence,/^Azaris [^\n]*\.$/)
    assert.deepEqual(keys(mac.entitlements).filter(key => !key.startsWith('cs.')),permissions)
  }
  assert.deepEqual(keys('entitlements.mac.plist'),['cs.allow-jit',...permissions])
})

test('the Mac code and its helper ship on a Mac and nowhere else',() => {
  for (const [platform,arch] of targets) for (const mode of ['preview','release']) {
    const config = configuration(mode,platform,arch)
    const parts = [...config.files,...config.extraResources.map(({from}) => from)].filter(path => /mac[/-]/.test(path) && path !== 'mac-access.cjs')
    assert.deepEqual(parts,platform === 'darwin' ? ['dist/mac/**','dist/mac-helper/azaris-helper'] : [])
  }
})
