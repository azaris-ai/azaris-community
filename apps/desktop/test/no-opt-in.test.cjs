// Someone who never turned Mac access on. test/no-opt-in.fixture.cjs runs the
// real main process and records everything it does to the Mac.
const {test} = require('node:test')
const assert = require('node:assert/strict')
const {execFileSync} = require('node:child_process')
const {mkdtempSync, readdirSync, rmSync, writeFileSync} = require('node:fs')
const {tmpdir} = require('node:os')
const {join} = require('node:path')

const desktop = join(__dirname,'..')
// Whether the app was left in Cloud, so that it opens there again. Only for
// someone who opened Cloud, and the only thing written then.
const place = /^fs\.writeFileSync .*left-in-cloud$/
const besides = did => did.filter(what => !place.test(what))
function run(t, build, scenario, {platform = 'darwin', files = {}} = {}) {
  const folder = mkdtempSync(join(tmpdir(),'no-opt-in-'))
  t.after(() => rmSync(folder,{recursive:true,force:true}))
  for (const [name,text] of Object.entries(files)) writeFileSync(join(folder,name),text)
  const out = execFileSync(process.execPath,[join(__dirname,'no-opt-in.fixture.cjs'),desktop,folder,build,platform,scenario],{encoding:'utf8',cwd:folder})
  assert.deepEqual(readdirSync(folder).sort(),Object.keys(files).sort(),'nothing is left in the data folder')
  return JSON.parse(out)
}

for (const build of ['official','community']) {
  test('someone who only works locally: nothing is written, started, opened, asked or sent ('+build+' build)',t => {
    for (const files of [{},{'state.json':'{"paired":null,"settings":{"terminal":true}}'},{'mac-access.json':'{"accepted":false}'}]) {
      const saw = run(t,build,'local',{files})
      assert.deepEqual(saw.did,[])
      assert.deepEqual(saw.workspace,['http://127.0.0.1:3212/api/hello'],'only the workspace on this computer is asked')
      assert.deepEqual(saw.loaded,[],'no Mac code is even loaded')
      assert.deepEqual(saw.windows.slice(0,2),['picker','workspace'])
      assert.ok(!saw.windows.includes('cloud'))
      assert.ok(!saw.channels.some(name => /^web-(mac|hosting|hermes)/.test(name)))
    }
  })

  test('someone who uses Cloud but never accepts: Cloud is asked who is signed in, and that is all ('+build+' build)',t => {
    const check = 'session.fetch https://azaris.ai/api/me'
    const out = run(t,build,'signed-out')
    assert.deepEqual(out.answers,[{available:false,reason:'signed-out'},{ok:false,reason:'signed-out'}])
    assert.deepEqual(besides(out.did),[check,check])
    const said = run(t,build,'signed-in')
    assert.deepEqual(said.answers,[{available:true},{ok:false,reason:'declined'}])
    assert.match(said.did.at(-1),place)
    assert.deepEqual(besides(said.did),[check,check,'dialog Let your Cloud agents use this Mac?'])
    for (const saw of [out,said]) {
      assert.deepEqual(saw.keys,['place','updates','notifications','offer'])
      assert.deepEqual(saw.loaded,[])
    }
  })
}

test('Windows and Linux never have any of it, whatever is in the data folder',t => {
  for (const platform of ['win32','linux']) {
    const saw = run(t,'official','signed-in',{platform,files:{'mac-access.json':'{"accepted":true}','state.json':'{"paired":{"device_id":"d1"}}'}})
    assert.deepEqual([besides(saw.did),saw.loaded,saw.keys,saw.answers],[[],[],['place'],[]])
    assert.deepEqual(saw.channels.filter(name => !/^(community|workspace):/.test(name)),['web-place:computer'])
  }
})
