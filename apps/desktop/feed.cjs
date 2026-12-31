// Puts signed Mac builds on an update feed. GitHub Actions runs it, never a
// build host (see .github/workflows/nightly.yml and stable.yml).
//
//   node feed.cjs next BUILD_NUMBER                the version of a new nightly build
//   node feed.cjs find [NIGHTLY]                   what releasing a nightly would give
//   node feed.cjs nightly UPDATES COMMIT DMG...    publishes a build update-manifest.cjs joined
//   node feed.cjs stable UPDATES COMMIT DMG...     the same, for everyone
//
// A regular release is built again from the commit of a nightly build, because
// the version is part of what is signed. Publishing needs FEED_KEY_ID and
// FEED_KEY_SECRET.
'use strict'
const {spawnSync} = require('node:child_process')
const {createHash} = require('node:crypto')
const {mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync} = require('node:fs')
const {tmpdir} = require('node:os')
const {basename, join} = require('node:path')
const {digest} = require('./packaging.cjs')
const {stampedIdentity} = require('./identity.cjs')
const {nightlyVersion} = require('./release-version.cjs')
const {compareVersions, parseVersion} = require('./versions.cjs')

const {feed:stable, nightlyFeed:nightly} = stampedIdentity('darwin',{azarisOfficialRelease:true})
const COMMIT = /^[0-9a-f]{40}$/
const FOREVER = 'public, max-age=31536000, immutable'
const MINUTE = 'public, max-age=60'
const MANIFEST = 'latest-mac.yml'

/** The parts of a manifest that matter here. Reads ours and the hosted app's. */
function parse(text) {
  const version = /^version: *(\S+)$/m.exec(text)?.[1]
  const files = [...text.matchAll(/^  - url: *"?([^"\s]+)"?\n    sha512: *"?([^"\s]+)"?\n    size: *(\d+)$/gm)]
    .map(([,url,sha512,size]) => ({url, sha512, size:Number(size)}))
  if (!parseVersion(version) || !files.length) throw Error('The update manifest is not readable')
  return {version, files}
}

function assertBothMacs({version, files}) {
  const wanted = ['arm64','x64'].map(arch => 'Azaris-'+version+'-mac-'+arch+'.zip')
  if (files.length !== 2 || wanted.some(name => !files.some(({url}) => url === name))) throw Error('Expected one update for each kind of Mac')
}

// curl signs the request. The key goes in on stdin, away from the process list.
function curlPut(url, file, headers) {
  const {FEED_KEY_ID:id, FEED_KEY_SECRET:secret} = process.env
  if (!/^[\w+/=-]+$/.test(id ?? '') || !/^[\w+/=-]+$/.test(secret ?? '')) throw Error('Set FEED_KEY_ID and FEED_KEY_SECRET')
  const {status, stderr} = spawnSync('curl',['-fsS','-K','-','--retry','5','--retry-all-errors','--aws-sigv4','aws:amz:auto:s3',
    ...Object.entries(headers).flatMap(([name,value]) => ['-H',name+': '+value]),'--upload-file',file,url],
  {input:'user = "'+id+':'+secret+'"\n', encoding:'utf8'})
  if (status !== 0) throw Error('Upload failed: '+(stderr ?? '').trim().slice(0,300))
}

function createFeeds({request = fetch, put = curlPut, storage = 'https://fly.storage.tigris.dev', log = console.log,
  pause = ms => new Promise(done => setTimeout(done,ms))} = {}) {
  const read = async url => {
    const response = await request(url,{headers:{'Cache-Control':'no-cache'}})
    // The storage answers 403 for a file that isn't there.
    if (response.status === 404 || response.status === 403) return null
    if (!response.ok) throw Error('Could not read '+url+' ('+response.status+')')
    return response
  }
  const text = async url => (await read(url))?.text() ?? null
  async function sha512(url) {
    const response = await read(url)
    if (!response) return null
    const hash = createHash('sha512')
    for await (const chunk of response.body) hash.update(chunk)
    return hash.digest('base64')
  }
  async function upload(url, file, cache) {
    const {hostname, pathname} = new URL(url)
    await put(storage+'/'+hostname.split('.')[0]+pathname,file,{'x-amz-content-sha256':await digest(file,'sha256','hex'), 'Cache-Control':cache,
      'Content-Type':{zip:'application/zip',yml:'text/yaml',json:'application/json',dmg:'application/x-apple-diskimage'}[file.split('.').pop()] ?? 'application/octet-stream'})
  }
  /** Adds a file that must never change. The same one again is fine, so a failed job can run again. */
  async function add(folder, file) {
    const url = folder+'/'+basename(file), wanted = await digest(file,'sha512','base64')
    const there = await sha512(url)
    if (there === wanted) return
    if (there) throw Error(basename(file)+' is already published with other contents')
    await upload(url,file,FOREVER)
    if (await sha512(url) !== wanted) throw Error(basename(file)+' did not arrive in one piece')
    log('Uploaded '+basename(file))
  }
  async function writeManifest(feed, body, scratch) {
    const file = join(scratch,MANIFEST)
    writeFileSync(file,body)
    await upload(feed+'/'+MANIFEST,file,MINUTE)
    // Copies of the old one may be served for the minute they are kept.
    for (let left = 24; await text(feed+'/'+MANIFEST).catch(() => null) !== body; left--) {
      if (!left) throw Error('The feed does not show the new manifest after two minutes. Check it by hand')
      await pause(5000)
    }
  }
  async function scratched(work) {
    const dir = mkdtempSync(join(tmpdir(),'azaris-feed-'))
    try { return await work(dir) } finally { rmSync(dir,{recursive:true,force:true}) }
  }

  /** The version of the regular release that is out. */
  async function released() {
    const live = await text(stable+'/'+MANIFEST)
    if (!live) throw Error('The regular feed is not readable')
    const {version} = parse(live)
    if (parseVersion(version).nightly) throw Error('The regular feed has a nightly build')
    return version
  }

  const next = async (current, build) => nightlyVersion(current,await released(),build)

  /** The regular release that a nightly build, or the newest one, would become. */
  async function find(nightlyBuild = '') {
    if (!nightlyBuild) {
      const live = await text(nightly+'/'+MANIFEST)
      if (!live) throw Error('There is no nightly build yet')
      nightlyBuild = parse(live).version
    }
    const parsed = parseVersion(nightlyBuild)
    if (!parsed?.nightly) throw Error('Expected a nightly version like 1.2.3-nightly.4, not '+nightlyBuild)
    const record = JSON.parse(await text(nightly+'/builds/'+nightlyBuild+'.json') ?? 'null')
    if (record?.version !== nightlyBuild || !COMMIT.test(record.commit)) throw Error('There is no nightly '+nightlyBuild)
    const out = await released()
    if (compareVersions(parsed.release,out) <= 0) throw Error('Azaris '+out+' is already out. Choose a newer nightly build')
    return {version:parsed.release, nightly:nightlyBuild, commit:record.commit}
  }

  async function publish(channel, {updates, commit, dmgs}) {
    const feed = {nightly,stable}[channel]
    if (!COMMIT.test(commit)) throw Error('Expected the full commit from main')
    const manifest = readFileSync(join(updates,MANIFEST),'utf8'), build = parse(manifest), {version} = build
    if ((channel === 'nightly') !== (parseVersion(version).nightly !== null)) throw Error(version+' does not belong on the '+channel+' feed')
    assertBothMacs(build)
    const names = dmgs.map(file => basename(file)).sort()
    if (names.join() !== ['arm64','x64'].map(arch => 'Azaris-'+version+'-mac-'+arch+'.dmg').join()) throw Error('Expected the installer for each kind of Mac')
    for (const {url,sha512:wanted,size} of build.files) {
      const file = join(updates,url)
      if (statSync(file).size !== size || await digest(file,'sha512','base64') !== wanted) throw Error(url+' is not the file in the manifest')
    }
    const live = await text(feed+'/'+MANIFEST)
    if (!live && channel === 'stable') throw Error('The regular feed is not readable')
    if (live && compareVersions(version,parse(live).version) < 0) throw Error('The '+channel+' feed already has '+parse(live).version)
    await scratched(async dir => {
      for (const name of readdirSync(updates).filter(name => /\.(zip|blockmap)$/.test(name))) await add(feed,join(updates,name))
      // What stable.yml needs to release a nightly build later.
      const record = join(dir,version+'.json')
      writeFileSync(record,JSON.stringify({version,commit,manifest},null,2)+'\n')
      await add(feed+'/builds',record)
      for (const file of dmgs) await add(feed+'/builds',file)
      // To stop a release, put this back.
      if (live) log('The manifest until now:\n'+live)
      await writeManifest(feed,manifest,dir) // Last: apps see the update from here on.
    })
    log('Azaris '+version+' is out')
    return version
  }

  return {next, find, publish}
}

module.exports = {createFeeds, parse}

async function main([command,...args]) {
  const feeds = createFeeds()
  if (command === 'next' && args.length === 1) console.log('version='+await feeds.next(require('./package.json').version,args[0]))
  else if (command === 'find' && args.length < 2) {
    for (const [name,value] of Object.entries(await feeds.find(args[0]))) console.log(name+'='+value)
  } else if (['nightly','stable'].includes(command) && args.length > 2) {
    await feeds.publish(command,{updates:args[0], commit:args[1], dmgs:args.slice(2)})
  } else throw Error('See the top of feed.cjs for how to use it')
}
if (require.main === module) main(process.argv.slice(2)).catch(error => { console.error(error.message); process.exitCode = 1 })
