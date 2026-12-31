// Joins the review bundles of the two Mac builds into what the update feed
// serves: both ZIPs, their blockmaps and one latest-mac.yml. Every Mac reads the
// same file and takes the ZIP for its own processor, so a manifest made from one
// build would leave the other kind of Mac without updates.
//
//   node update-manifest.cjs ARM64_REVIEW X64_REVIEW OUTPUT
//
// It publishes nothing.
'use strict'
const {copyFileSync, mkdirSync, readFileSync, writeFileSync} = require('node:fs')
const {basename, join} = require('node:path')
const {digest, plan, updateFile} = require('./packaging.cjs')

/** YAML with the version on a line of its own. Values are quoted as JSON, which YAML reads the same. */
function manifestText({version, files}) {
  const lines = ['version: '+version,'files:']
  for (const {url,sha512,size} of files) {
    lines.push('  - url: '+JSON.stringify(url),'    sha512: '+JSON.stringify(sha512),'    size: '+size)
  }
  // An older form of the same. Updaters that know files ignore it.
  lines.push('path: '+JSON.stringify(files[0].url),'sha512: '+JSON.stringify(files[0].sha512))
  return lines.join('\n')+'\n'
}

async function review(folder, arch) {
  const source = JSON.parse(readFileSync(join(folder,'source.json'),'utf8'))
  if (source.target !== 'mac-'+arch) throw Error('Expected the review bundle of the '+arch+' Mac build in '+basename(folder))
  const p = plan('release','darwin',arch,source.version)
  const names = [p.stem+'.zip',p.stem+'.zip.blockmap']
  for (const name of names) {
    const wanted = source.sha256?.['updates/'+name]
    if (!wanted || await digest(join(folder,'updates',name),'sha256','hex') !== wanted) throw Error(name+' is not the file that was reviewed')
  }
  return {commit:source.commit, version:source.version, folder, names, file:await updateFile(p,join(folder,'updates',names[0]))}
}

async function joinUpdates({arm64, x64, output}) {
  const builds = [await review(arm64,'arm64'), await review(x64,'x64')]
  if (builds[0].version !== builds[1].version || !builds[0].commit || builds[0].commit !== builds[1].commit) {
    throw Error('The two Mac builds are not from the same release')
  }
  mkdirSync(output) // Fails if it is there, so an old file is never mixed in.
  for (const {folder,names} of builds) for (const name of names) copyFileSync(join(folder,'updates',name),join(output,name))
  const manifest = join(output,'latest-mac.yml')
  // Written last, as it has to be uploaded last.
  writeFileSync(manifest,manifestText({version:builds[0].version, files:builds.map(({file}) => file)}),{flag:'wx'})
  return manifest
}

module.exports = {joinUpdates, manifestText}

if (require.main === module) {
  const [arm64,x64,output,...rest] = process.argv.slice(2)
  if (!output || rest.length) {
    console.error('Usage: node update-manifest.cjs ARM64_REVIEW X64_REVIEW OUTPUT')
    process.exitCode = 1
  } else {
    joinUpdates({arm64, x64, output})
      .then(file => console.log('Wrote '+file+'. Nothing was published. Upload it after the ZIPs and blockmaps beside it.'))
      .catch(error => { console.error(error.message); process.exitCode = 1 })
  }
}
