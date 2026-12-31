// The update feeds, with storage in memory. Nothing leaves this computer.
const {test} = require('node:test')
const assert = require('node:assert/strict')
const {createHash} = require('node:crypto')
const {mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} = require('node:fs')
const {tmpdir} = require('node:os')
const {join} = require('node:path')
const {createFeeds, parse} = require('../feed.cjs')
const {manifestText} = require('../update-manifest.cjs')
const {FEED, NIGHTLY_FEED} = require('../updater.cjs')

const COMMIT = 'a'.repeat(40)
const REGULAR = 'version: 0.8.6\nfiles:\n  - url: "Azaris-0.8.6-mac-x64.zip"\n    sha512: "abc=="\n    size: 5\nstagingPercentage: 10\n'
const latest = '/latest-mac.yml'

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(),'azaris-feed-test-'))
  t.after(() => rmSync(root,{recursive:true,force:true}))
  const files = new Map([[FEED+latest,REGULAR]]), puts = []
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

test('a nightly goes out with its manifest last, and leaves the regular feed alone', async t => {
  const s = fixture(t)
  await s.feeds.publish('nightly',s.build('0.9.0-nightly.7'))
  assert.equal(live(s,NIGHTLY_FEED),'0.9.0-nightly.7')
  assert.equal(s.puts.at(-1),NIGHTLY_FEED+latest)
  assert.ok(s.puts.every(url => url.startsWith(NIGHTLY_FEED+'/')))
  assert.equal(s.files.get(FEED+latest),REGULAR)
  assert.deepEqual(await s.feeds.find(),{version:'0.9.0', nightly:'0.9.0-nightly.7', commit:COMMIT})
})

test('a publish waits while the feed still serves the old manifest, but not forever', async t => {
  const s = fixture(t)
  s.serveOld(3)
  await s.feeds.publish('nightly',s.build('0.9.0-nightly.7'))
  assert.equal(s.pauses(),3)
  s.serveOld(Infinity)
  await assert.rejects(s.feeds.publish('nightly',s.build('0.9.0-nightly.8')),/after two minutes/)
  assert.equal(s.pauses(),24)
})

test('a nightly can run again, but never replaces a published file or a newer version', async t => {
  const s = fixture(t), first = s.build('0.9.0-nightly.7')
  // The upload of one app breaks off, so nobody is offered it.
  s.failOn(url => url.endsWith('x64.zip'))
  await assert.rejects(s.feeds.publish('nightly',first),/one piece/)
  assert.equal(s.files.has(NIGHTLY_FEED+latest),false)
  s.failOn(null)
  s.files.delete(NIGHTLY_FEED+'/Azaris-0.9.0-nightly.7-mac-x64.zip')
  await s.feeds.publish('nightly',first)
  await assert.rejects(s.feeds.publish('nightly',s.build('0.9.0-nightly.7',' again')),/already published/)
  await assert.rejects(s.feeds.publish('nightly',s.build('0.9.0-nightly.6')),/already has 0\.9\.0-nightly\.7/)
})

test('a nightly must match its manifest and include both kinds of Mac', async t => {
  const s = fixture(t), changed = s.build('0.9.0-nightly.7'), partial = s.build('0.9.0-nightly.8')
  writeFileSync(join(changed.updates,'Azaris-0.9.0-nightly.7-mac-arm64.zip'),'other')
  await assert.rejects(s.feeds.publish('nightly',changed),/not the file/)
  const manifest = join(partial.updates,'latest-mac.yml')
  writeFileSync(manifest,readFileSync(manifest,'utf8').replace(/ {2}- url: "Azaris-0\.9\.0-nightly\.8-mac-x64[^]*?size: \d+\n/,''))
  await assert.rejects(s.feeds.publish('nightly',partial),/each kind of Mac/)
  await assert.rejects(s.feeds.publish('nightly',{...s.build('0.9.0-nightly.9'),dmgs:[]}),/installer/)
  assert.deepEqual(s.puts,[])
})

test('a regular release goes to everyone, and the next nightly leads up to the one after', async t => {
  const s = fixture(t)
  assert.equal(await s.feeds.next('0.9.0','7'),'0.9.0-nightly.7')
  await s.feeds.publish('nightly',s.build('0.9.0-nightly.7'))
  await s.feeds.publish('nightly',s.build('0.9.0-nightly.8'))
  assert.equal((await s.feeds.find('0.9.0-nightly.7')).nightly,'0.9.0-nightly.7')
  s.puts.length = 0
  await s.feeds.publish('stable',s.build('0.9.0'))
  assert.equal(live(s,FEED),'0.9.0')
  assert.doesNotMatch(String(s.files.get(FEED+latest)),/staging/)
  assert.equal(s.puts.at(-1),FEED+latest)
  assert.ok(s.puts.every(url => url.startsWith(FEED+'/')))
  assert.ok(s.files.has(FEED+'/builds/Azaris-0.9.0-mac-arm64.dmg'))
  assert.equal(live(s,NIGHTLY_FEED),'0.9.0-nightly.8')
  // What is out can't be released again, from this nightly or another.
  await assert.rejects(s.feeds.find(),/0\.9\.0 is already out/)
  await assert.rejects(s.feeds.publish('stable',s.build('0.9.0',' again')),/already published/)
  await assert.rejects(s.feeds.publish('stable',s.build('0.8.9')),/already has 0\.9\.0/)
  assert.equal(await s.feeds.next('0.9.0','9'),'0.9.1-nightly.9')
})

test('each feed takes only its own kind of version', async t => {
  const s = fixture(t)
  const regular = s.build('0.9.0')
  await assert.rejects(s.feeds.publish('stable',s.build('0.9.0-nightly.7')),/does not belong/)
  await assert.rejects(s.feeds.publish('nightly',regular),/does not belong/)
  await assert.rejects(s.feeds.find(),/no nightly build yet/)
  await assert.rejects(s.feeds.find('0.9.0-nightly.7'),/no nightly 0\.9\.0-nightly\.7/)
  await assert.rejects(s.feeds.find('0.8.8'),/Expected a nightly version/)
  s.files.delete(FEED+latest)
  await assert.rejects(s.feeds.next('0.9.0','7'),/not readable/)
  await assert.rejects(s.feeds.publish('stable',regular),/not readable/)
  assert.deepEqual(s.puts,[])
})
