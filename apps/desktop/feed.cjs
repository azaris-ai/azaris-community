// Puts signed Mac builds on an update feed. GitHub Actions runs it, never a
// build host (see .github/workflows/nightly.yml and stable.yml).
//
//   node feed.cjs nightly UPDATES COMMIT DMG...    a build update-manifest.cjs joined
//   node feed.cjs find [VERSION]                   which nightly a release would be
//   node feed.cjs stable VERSION PERCENT [--replace-hosted-app]
//
// A regular release is a nightly build, copied: people get the very files that
// nightly users already run. Needs FEED_KEY_ID and FEED_KEY_SECRET to write.
'use strict'
const {spawnSync} = require('node:child_process')
const {createHash} = require('node:crypto')
const {createWriteStream, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync} = require('node:fs')
const {tmpdir} = require('node:os')
const {basename, join} = require('node:path')
const {Readable} = require('node:stream')
const {pipeline} = require('node:stream/promises')
const {digest} = require('./packaging.cjs')
const {stampedIdentity} = require('./identity.cjs')

const {feed:stable, nightlyFeed:nightly} = stampedIdentity('darwin',{azarisOfficialRelease:true})
const VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/
const FOREVER = 'public, max-age=31536000, immutable'
const MINUTE = 'public, max-age=60'
const MANIFEST = 'latest-mac.yml'

function compare(a, b) {
  const [x,y] = [a,b].map(v => VERSION.exec(v)?.slice(1).map(Number))
  if (!x || !y) throw Error('Expected versions like 1.2.3')
  const i = x.findIndex((n,at) => n !== y[at])
  return i < 0 ? 0 : x[i]-y[i]
}

/** The parts of a manifest that matter here. Reads ours and the hosted app's. */
function parse(text) {
  const version = /^version: *(\S+)$/m.exec(text)?.[1]
  const files = [...text.matchAll(/^  - url: *"?([^"\s]+)"?\n    sha512: *"?([^"\s]+)"?\n    size: *(\d+)$/gm)]
    .map(([,url,sha512,size]) => ({url, sha512, size:Number(size)}))
  if (!VERSION.test(version ?? '') || !files.length) throw Error('The update manifest is not readable')
  return {version, files}
}

function assertBothMacs({version, files}) {
  const wanted = ['arm64','x64'].map(arch => 'Azaris-'+version+'-mac-'+arch+'.zip')
  if (files.length !== 2 || wanted.some(name => !files.some(({url}) => url === name))) throw Error('Expected one update for each kind of Mac')
}

const withStaging = (text, percent) => text.replace(/^stagingPercentage:.*\n/m,'')+(percent < 100 ? 'stagingPercentage: '+percent+'\n' : '')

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

  async function publishNightly({updates, commit, dmgs}) {
    if (!/^[0-9a-f]{40}$/.test(commit)) throw Error('Expected the full commit from main')
    const manifest = readFileSync(join(updates,MANIFEST),'utf8'), build = parse(manifest), {version} = build
    assertBothMacs(build)
    const names = dmgs.map(file => basename(file)).sort()
    if (names.join() !== ['arm64','x64'].map(arch => 'Azaris-'+version+'-mac-'+arch+'.dmg').join()) throw Error('Expected the installer for each kind of Mac')
    for (const {url,sha512:wanted,size} of build.files) {
      const file = join(updates,url)
      if (statSync(file).size !== size || await digest(file,'sha512','base64') !== wanted) throw Error(url+' is not the file in the manifest')
    }
    const live = await text(nightly+'/'+MANIFEST)
    if (live && compare(version,parse(live).version) < 0) throw Error('The nightly feed already has '+parse(live).version)
    await scratched(async dir => {
      for (const name of readdirSync(updates).filter(name => /\.(zip|blockmap)$/.test(name))) await add(nightly,join(updates,name))
      // What stable.yml needs to release this build later.
      const record = join(dir,version+'.json')
      writeFileSync(record,JSON.stringify({version,commit,manifest},null,2)+'\n')
      await add(nightly+'/builds',record)
      for (const file of dmgs) await add(nightly+'/builds',file)
      await writeManifest(nightly,manifest,dir) // Last: apps see the update from here on.
    })
    log('Nightly '+version+' is out')
    return version
  }

  /** The nightly build with this version, or the newest one. */
  async function find(version = '') {
    if (!version) {
      const live = await text(nightly+'/'+MANIFEST)
      if (!live) throw Error('There is no nightly build yet')
      version = parse(live).version
    }
    if (!VERSION.test(version)) throw Error('Expected a version like 1.2.3')
    const record = JSON.parse(await text(nightly+'/builds/'+version+'.json') ?? 'null')
    if (record?.version !== version || !/^[0-9a-f]{40}$/.test(record.commit)) throw Error('There is no nightly '+version)
    const build = parse(record.manifest)
    if (build.version !== version) throw Error('The record of '+version+' is wrong')
    assertBothMacs(build)
    return {version, commit:record.commit, manifest:record.manifest, files:build.files}
  }

  async function publishStable({version, percent, replaceHosted = false}) {
    if (!Number.isInteger(percent) || percent < 1 || percent > 100) throw Error('Choose a percentage from 1 to 100')
    if (!version) throw Error('Name the version that was approved')
    const build = await find(version)
    const live = await text(stable+'/'+MANIFEST)
    if (!live) throw Error('The regular feed is not readable')
    if (/Azaris-Desktop-/.test(live) && !replaceHosted) {
      throw Error('The regular feed still has the hosted Azaris Desktop app. This release would replace it for every customer')
    }
    // The same version again changes how many Macs get it.
    if (compare(version,parse(live).version) < 0) throw Error('The regular feed already has '+parse(live).version)
    await scratched(async dir => {
      for (const {url,sha512:wanted,size} of build.files) {
        for (const name of [url,url+'.blockmap']) {
          const response = await read(nightly+'/'+name)
          if (!response) throw Error(name+' is missing from the nightly feed')
          await pipeline(Readable.fromWeb(response.body),createWriteStream(join(dir,name)))
        }
        if (statSync(join(dir,url)).size !== size || await digest(join(dir,url),'sha512','base64') !== wanted) throw Error(url+' changed since it was built')
      }
      for (const {url} of build.files) for (const name of [url,url+'.blockmap']) await add(stable,join(dir,name))
      // To stop a release, put this back.
      log('The manifest until now:\n'+live)
      await writeManifest(stable,withStaging(build.manifest,percent),dir)
    })
    log('Azaris '+version+' is out for '+percent+'% of Macs')
  }

  return {publishNightly, find, publishStable}
}

module.exports = {createFeeds, compare, parse, withStaging}

async function main([command,...args]) {
  const feeds = createFeeds()
  if (command === 'nightly' && args.length > 2) await feeds.publishNightly({updates:args[0], commit:args[1], dmgs:args.slice(2)})
  else if (command === 'find' && args.length < 2) {
    const {version, commit} = await feeds.find(args[0])
    console.log('version='+version+'\ncommit='+commit)
  } else if (command === 'stable' && (args.length === 2 || (args.length === 3 && args[2] === '--replace-hosted-app'))) {
    await feeds.publishStable({version:args[0], percent:Number(args[1]), replaceHosted:args.length === 3})
  } else throw Error('See the top of feed.cjs for how to use it')
}
if (require.main === module) main(process.argv.slice(2)).catch(error => { console.error(error.message); process.exitCode = 1 })
