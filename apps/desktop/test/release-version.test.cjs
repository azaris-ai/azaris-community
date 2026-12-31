const {test} = require('node:test')
const assert = require('node:assert/strict')
const {execFileSync} = require('node:child_process')
const {mkdtempSync, readFileSync, rmSync} = require('node:fs')
const {tmpdir} = require('node:os')
const {join} = require('node:path')
const {nightlyVersion, setVersion} = require('../release-version.cjs')
const {compareVersions, parseVersion} = require('../versions.cjs')

test('a nightly leads up to the next patch, or to the higher version package.json names', () => {
  assert.equal(nightlyVersion('0.9.0','0.8.6','12'),'0.9.0-nightly.12')
  assert.equal(nightlyVersion('0.9.0','0.9.0','13'),'0.9.1-nightly.13')
  assert.equal(nightlyVersion('0.9.0','0.9.9','130'),'0.9.10-nightly.130')
  for (const args of [['0.9.0','0.8.6','0'],['0.9.0','0.8.6','012'],['0.9.0','0.8.6',''],['0.9.0','0.8.6','1; ls'],['0.9.0-beta','0.8.6','3'],
    ['0.9.0-nightly.1','0.8.6','3'],['0.9.0','0.8.6-nightly.1','3']]) assert.throws(() => nightlyVersion(...args),undefined,args.join(' '))
})

test('every update moves forward: from the old numbers, between nightlies, and to each release', () => {
  const line = ['0.2.47','0.8.6','0.8.10','0.9.0-nightly.9','0.9.0-nightly.11','0.9.0','0.9.1-nightly.12','0.9.1','0.10.0-nightly.13','0.10.0']
  line.forEach((a,i) => line.forEach((b,j) => assert.equal(Math.sign(compareVersions(a,b)),Math.sign(i-j),a+' '+b)))
  for (const bad of ['1.2','01.2.3','1.2.3-beta.1','1.2.3-nightly','1.2.3-nightly.0','1.2.3-nightly.4\n','v1.2.3',undefined]) {
    assert.equal(parseVersion(bad),null)
    assert.throws(() => compareVersions(bad,'1.2.3'))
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
    const start = git(root,'rev-parse','HEAD')
    assert.equal(setVersion(root,before),before)
    assert.equal(git(root,'rev-parse','HEAD'),start,'it already has that version')
    assert.throws(() => setVersion(root,'0.0.1-nightly.5'),/older/)
    const version = setVersion(root,'99.0.0-nightly.98765')
    assert.equal(git(root,'status','--porcelain'),'')
    for (const file of ['apps/desktop/package-lock.json','services/local/version.go','THIRD_PARTY_NOTICES.md']) {
      assert.ok(readFileSync(join(root,file),'utf8').includes(version),file)
    }
    return git(root,'rev-parse','HEAD')
  })
  assert.equal(commits[0],commits[1])
})
