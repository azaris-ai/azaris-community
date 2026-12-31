// Gives this checkout the version of one build and commits it here, as an
// official build needs a clean checkout. The commit is never pushed.
//
//   node release-version.cjs VERSION
//
// Both Macs run this on the same commit and must end up with the same one
// (update-manifest.cjs compares them), so nothing in the commit may depend on
// the time or the machine.
'use strict'
const {execFileSync} = require('node:child_process')
const {readFileSync, writeFileSync} = require('node:fs')
const {join, resolve} = require('node:path')
const {compareVersions, parseVersion} = require('./versions.cjs')

/**
 * A nightly build leads up to the release after the one that is out. That is
 * the next patch, unless package.json already names a higher version.
 */
function nightlyVersion(current, released, build) {
  const [ours,out] = [current,released].map(parseVersion)
  if (!ours || ours.nightly || !out || out.nightly || !/^[1-9]\d{0,8}$/.test(build)) throw Error('Expected two regular versions and a build number')
  const [major,minor,patch] = out.numbers
  const next = compareVersions(current,released) > 0 ? current : [major,minor,patch+1].join('.')
  return next+'-nightly.'+build
}

function setVersion(root, version) {
  const wanted = parseVersion(version)
  if (!wanted) throw Error('Expected a version like 1.2.3 or 1.2.3-nightly.4')
  const git = (args, env) => execFileSync('git',args,{cwd:root, encoding:'utf8', env:{...process.env,...env}}).trim()
  if (git(['status','--porcelain'])) throw Error('Use a clean checkout')
  const {version:before} = JSON.parse(readFileSync(join(root,'apps/desktop/package.json'),'utf8'))
  if (before === version) return version // The first release of a series.
  if (compareVersions(wanted.release,before) < 0) throw Error(version+' is older than '+before)
  const edit = (path, change) => {
    const file = join(root,path), before = readFileSync(file,'utf8'), after = change(before)
    if (after === before) throw Error('Could not set the version in '+path)
    writeFileSync(file,after)
  }
  edit('apps/desktop/package.json',text => {
    const pkg = JSON.parse(text)
    pkg.version = version
    return JSON.stringify(pkg,null,2)+'\n'
  })
  edit('apps/desktop/package-lock.json',text => {
    const lock = JSON.parse(text)
    lock.version = lock.packages[''].version = version
    return JSON.stringify(lock,null,2)+'\n'
  })
  // The app compares this with its own version to offer updating a workspace.
  edit('services/local/version.go',text => text.replace(/^const version = ".*"$/m,'const version = "'+version+'"'))
  execFileSync('python3',['-B','scripts/third_party.py','--write'],{cwd:root, stdio:'ignore'})
  const date = git(['show','-s','--format=%cI','HEAD'])
  const who = {NAME:'Azaris', EMAIL:'releases@azaris.invalid', DATE:date}
  git(['-c','commit.gpgsign=false','commit','-qam','Azaris '+version],
    Object.fromEntries(['AUTHOR','COMMITTER'].flatMap(role => Object.entries(who).map(([key,value]) => ['GIT_'+role+'_'+key,value]))))
  return version
}

module.exports = {nightlyVersion, setVersion}

if (require.main === module) {
  try { console.log(setVersion(resolve(__dirname,'../..'),process.argv[2] ?? '')) }
  catch (error) { console.error(error.message); process.exitCode = 1 }
}
