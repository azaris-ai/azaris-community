const {test} = require('node:test')
const assert = require('node:assert/strict')
const {execFileSync} = require('node:child_process')
const {mkdtempSync, readFileSync, rmSync} = require('node:fs')
const {tmpdir} = require('node:os')
const {join} = require('node:path')
const {nightlyVersion, setVersion} = require('../release-version.cjs')

test('the build number is the patch, and never goes back', () => {
  assert.equal(nightlyVersion('0.8.0','12'),'0.8.12')
  assert.equal(nightlyVersion('1.4.0','130'),'1.4.130')
  for (const [version,build] of [['0.8.20','12'],['0.8.12','12'],['0.8.0','0'],['0.8.0','012'],['0.8.0',''],['0.8.0','1; ls'],['0.8.0-beta','3']]) {
    assert.throws(() => nightlyVersion(version,build),undefined,version+' '+build)
  }
})

test('two machines make the same commit, with the version everywhere', t => {
  const git = (cwd,...args) => execFileSync('git',args,{cwd,encoding:'utf8',stdio:['ignore','pipe','ignore']}).trim()
  const source = join(__dirname,'../../..')
  const scratch = mkdtempSync(join(tmpdir(),'azaris-version-'))
  t.after(() => rmSync(scratch,{recursive:true,force:true}))
  const commits = ['one','two'].map(name => {
    const root = join(scratch,name)
    git(scratch,'clone','-q','--depth','1','file://'+source,root)
    git(root,'config','user.name',name) // The machine's own name stays out of it.
    const {version:before} = JSON.parse(readFileSync(join(root,'apps/desktop/package.json'),'utf8'))
    const version = setVersion(root,'98765')
    assert.equal(version,before.replace(/\d+$/,'98765'))
    assert.equal(git(root,'status','--porcelain'),'')
    for (const file of ['apps/desktop/package-lock.json','services/local/version.go','THIRD_PARTY_NOTICES.md']) {
      assert.ok(readFileSync(join(root,file),'utf8').includes(version),file)
    }
    return git(root,'rev-parse','HEAD')
  })
  assert.equal(commits[0],commits[1])
})
