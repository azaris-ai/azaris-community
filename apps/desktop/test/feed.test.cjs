// The update feeds, with storage in memory. Nothing leaves this computer.
const {test} = require('node:test')
const assert = require('node:assert/strict')
const {createHash} = require('node:crypto')
const {mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} = require('node:fs')
const {tmpdir} = require('node:os')
const {join} = require('node:path')
const {createFeeds, compare, parse} = require('../feed.cjs')
const {manifestText} = require('../update-manifest.cjs')
const {FEED, NIGHTLY_FEED} = require('../updater.cjs')

const COMMIT = 'a'.repeat(40)
const HOSTED = 'version: 0.2.47\nfiles:\n  - url: Azaris-Desktop-0.2.47-x64.zip\n    sha512: abc==\n    size: 5\npath: x\n'
const latest = '/latest-mac.yml'

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(),'azaris-feed-test-'))
  t.after(() => rmSync(root,{recursive:true,force:true}))
  const files = new Map([[FEED+latest,HOSTED]]), puts = []
  let breakUpload, stale = 0, old = 0, pauses = 0
  const feeds = createFeeds({
    storage:'https://storage.test', log:() => {},
    pause:async () => { pauses++ },
    request:async url => url.endsWith(latest) && old-- > 0 ? new Response('version: 0.0.1\n') : files.has(url) ? new Response(files.get(url)) : new Response('',{status:403}),
    put:async (url,file,headers) => {
      const [,bucket,path] = /^https:\/\/storage\.test\/([^/]+)(\/.+)$/.exec(url)
      const body = readFileSync(file)
      assert.equal(headers['x-amz-content-sha256'],createHash('sha256').update(body).digest('hex'))
      const name = 'https://'+bucket+'.t3.tigrisfiles.io'+path
      puts.push(name)
      if (name.endsWith(latest)) old = stale
      files.set(name,breakUpload?.(name) ? Buffer.from('half') : body)
    },
  })
  function build(version, salt = '') {
    const dir = join(root,version+salt)
    mkdirSync(dir)
    const entries = ['arm64','x64'].map(arch => {
      const url = 'Azaris-'+version+'-mac-'+arch+'.zip', body = 'app '+url+salt
      writeFileSync(join(dir,url),body)
      writeFileSync(join(dir,url+'.blockmap'),'map '+url)
      writeFileSync(join(dir,url.replace('zip','dmg')),'dmg '+url)
      return {url, sha512:createHash('sha512').update(body).digest('base64'), size:body.length}
    })
    writeFileSync(join(dir,'latest-mac.yml'),manifestText({version,files:entries}))
    return {updates:dir, commit:COMMIT, dmgs:entries.map(({url}) => join(dir,url.replace('zip','dmg')))}
  }
  return {feeds, files, puts, build, failOn:check => { breakUpload = check }, serveOld:times => { stale = times; old = pauses = 0 }, pauses:() => pauses}
}
const live = (s, feed) => parse(String(s.files.get(feed+latest))).version

test('versions compare by number', () => {
  assert.ok(compare('0.8.10','0.8.9') > 0)
  assert.ok(compare('0.9.0','0.8.99') > 0)
  assert.equal(compare('1.2.3','1.2.3'),0)
  assert.throws(() => compare('1.2','1.2.3'))
})

test('a nightly goes out with its manifest last, and leaves the regular feed alone', async t => {
  const s = fixture(t)
  await s.feeds.publishNightly(s.build('0.8.7'))
  assert.equal(live(s,NIGHTLY_FEED),'0.8.7')
  assert.equal(s.puts.at(-1),NIGHTLY_FEED+latest)
  assert.ok(s.puts.every(url => url.startsWith(NIGHTLY_FEED+'/')))
  assert.equal(s.files.get(FEED+latest),HOSTED)
  const {version,commit} = await s.feeds.find()
  assert.deepEqual({version,commit},{version:'0.8.7',commit:COMMIT})
})

test('a publish waits while the feed still serves the old manifest, but not forever', async t => {
  const s = fixture(t)
  s.serveOld(3)
  await s.feeds.publishNightly(s.build('0.8.7'))
  assert.equal(s.pauses(),3)
  s.serveOld(Infinity)
  await assert.rejects(s.feeds.publishNightly(s.build('0.8.8')),/after two minutes/)
  assert.equal(s.pauses(),24)
})

test('a nightly can run again, but never replaces a published file or a newer version', async t => {
  const s = fixture(t), first = s.build('0.8.7')
  // The upload of one app breaks off, so nobody is offered it.
  s.failOn(url => url.endsWith('x64.zip'))
  await assert.rejects(s.feeds.publishNightly(first),/one piece/)
  assert.equal(s.files.has(NIGHTLY_FEED+latest),false)
  s.failOn(null)
  s.files.delete(NIGHTLY_FEED+'/Azaris-0.8.7-mac-x64.zip')
  await s.feeds.publishNightly(first)
  await assert.rejects(s.feeds.publishNightly(s.build('0.8.7',' again')),/already published/)
  await assert.rejects(s.feeds.publishNightly(s.build('0.8.6')),/already has 0\.8\.7/)
})

test('a nightly must match its manifest and include both kinds of Mac', async t => {
  const s = fixture(t), changed = s.build('0.8.7'), partial = s.build('0.8.8')
  writeFileSync(join(changed.updates,'Azaris-0.8.7-mac-arm64.zip'),'other')
  await assert.rejects(s.feeds.publishNightly(changed),/not the file/)
  const manifest = join(partial.updates,'latest-mac.yml')
  writeFileSync(manifest,readFileSync(manifest,'utf8').replace(/ {2}- url: "Azaris-0\.8\.8-mac-x64[^]*?size: \d+\n/,''))
  await assert.rejects(s.feeds.publishNightly(partial),/each kind of Mac/)
  await assert.rejects(s.feeds.publishNightly({...s.build('0.8.9'),dmgs:[]}),/installer/)
  assert.deepEqual(s.puts,[])
})

test('a regular release is the approved nightly, byte for byte', async t => {
  const s = fixture(t)
  await s.feeds.publishNightly(s.build('0.8.7'))
  await s.feeds.publishNightly(s.build('0.8.8'))
  s.puts.length = 0
  await assert.rejects(s.feeds.publishStable({version:'0.8.7',percent:10}),/replace it for every customer/)
  await assert.rejects(s.feeds.publishStable({version:'0.8.5',percent:10,replaceHosted:true}),/no nightly 0\.8\.5/)
  await assert.rejects(s.feeds.publishStable({version:'',percent:10,replaceHosted:true}),/approved/)
  assert.deepEqual(s.puts,[])

  await s.feeds.publishStable({version:'0.8.7',percent:10,replaceHosted:true})
  assert.equal(live(s,FEED),'0.8.7')
  assert.match(String(s.files.get(FEED+latest)),/^stagingPercentage: 10$/m)
  assert.equal(s.puts.at(-1),FEED+latest)
  for (const arch of ['arm64','x64']) {
    const name = '/Azaris-0.8.7-mac-'+arch+'.zip'
    assert.deepEqual(s.files.get(FEED+name),s.files.get(NIGHTLY_FEED+name))
  }
  // The same version for everyone uploads only the manifest again.
  s.puts.length = 0
  await s.feeds.publishStable({version:'0.8.7',percent:100})
  assert.deepEqual(s.puts,[FEED+latest])
  assert.doesNotMatch(String(s.files.get(FEED+latest)),/stagingPercentage/)
  await s.feeds.publishStable({version:'0.8.8',percent:100})
  await assert.rejects(s.feeds.publishStable({version:'0.8.7',percent:100}),/already has 0\.8\.8/)
})

test('a nightly that changed after it was built is never released', async t => {
  const s = fixture(t)
  await s.feeds.publishNightly(s.build('0.8.7'))
  s.files.set(NIGHTLY_FEED+'/Azaris-0.8.7-mac-x64.zip','something else')
  s.puts.length = 0
  await assert.rejects(s.feeds.publishStable({version:'0.8.7',percent:100,replaceHosted:true}),/changed since/)
  assert.deepEqual(s.puts,[])
})
