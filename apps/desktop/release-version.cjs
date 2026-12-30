// Gives this checkout the version of one nightly build and commits it here, as
// an official build needs a clean checkout. The commit is never pushed.
//
//   node release-version.cjs BUILD_NUMBER
//
// The version is package.json's major.minor with the build number as the patch,
// so every build is newer than the one before it. Both Macs run this on the same
// commit and must end up with the same one (update-manifest.cjs compares them),
// so nothing in the commit may depend on the time or the machine.
'use strict'
const {execFileSync} = require('node:child_process')
const {readFileSync, writeFileSync} = require('node:fs')
const {join, resolve} = require('node:path')

function nightlyVersion(current, build) {
  const [, major, minor, patch] = /^(\d+)\.(\d+)\.(\d+)$/.exec(current) ?? []
  if (!major || !/^[1-9]\d{0,8}$/.test(build)) throw Error('Expected a stable version and a build number')
  if (Number(build) <= Number(patch)) throw Error('Build '+build+' is not newer than '+current)
  return major+'.'+minor+'.'+build
}

function setVersion(root, build) {
  const git = (args, env) => execFileSync('git',args,{cwd:root, encoding:'utf8', env:{...process.env,...env}}).trim()
  if (git(['status','--porcelain'])) throw Error('Use a clean checkout')
  const edit = (path, change) => {
    const file = join(root,path), before = readFileSync(file,'utf8'), after = change(before)
    if (after === before) throw Error('Could not set the version in '+path)
    writeFileSync(file,after)
  }
  let version
  edit('apps/desktop/package.json',text => {
    const pkg = JSON.parse(text)
    pkg.version = version = nightlyVersion(pkg.version,build)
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
