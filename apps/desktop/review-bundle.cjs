// Called after the platform-specific signature checks. This directory is a
// handoff to a reviewer, never a public upload or proof of the signer's identity.
'use strict'
const {copyFileSync, lstatSync, mkdirSync, writeFileSync} = require('node:fs')
const {join} = require('node:path')
const {installerMetadata, updateFile, plan, digest} = require('./packaging.cjs')

async function writeReviewBundle(p, dir, commit) {
  const expected = plan('release', p.platform, p.arch, p.version)
  if (!p.official || ['target','stem','installer','autoUpdate'].some(key => p[key] !== expected[key])) {
    throw Error('Only official release artifacts can be reviewed')
  }
  if (!/^[0-9a-f]{40}$/.test(commit)) throw Error('Expected full release commit')
  const bundle = join(dir, 'review')
  mkdirSync(bundle)
  const hashes = {}
  const json = (path, data) => writeFileSync(join(bundle, path), JSON.stringify(data, null, 2)+'\n', {flag:'wx'})
  async function copy(folder, name) {
    const source = join(dir, name)
    const stat = lstatSync(source)
    if (!stat.isFile() || !stat.size) throw Error('Expected a nonempty release artifact')
    const relative = folder+'/'+name
    const file = join(bundle, relative)
    copyFileSync(source, file)
    hashes[relative] = await digest(file, 'sha256', 'hex')
    return file
  }

  const releases = 'releases/'+p.version
  mkdirSync(join(bundle, releases), {recursive:true})
  const installer = await copy(releases, p.installer)
  if (p.platform === 'linux') await copy(releases, p.installer+'.asc')
  if (p.autoUpdate) {
    // No latest-mac.yml here. One file lists both kinds of Mac, so it takes both
    // review bundles to write it (update-manifest.cjs).
    mkdirSync(join(bundle, 'updates'))
    await updateFile(p, await copy('updates', p.stem+'.zip'))
    await copy('updates', p.stem+'.zip.blockmap')
  }
  json('source.json', {commit, target:p.target, version:p.version, sha256:hashes})
  // Written last so a failed build never looks complete.
  json('community-releases.json', await installerMetadata(p, installer))
  return bundle
}
module.exports = {writeReviewBundle}
