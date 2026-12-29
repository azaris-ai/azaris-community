const {test} = require('node:test')
const assert = require('node:assert/strict')
const {readFileSync} = require('node:fs')
const {join} = require('node:path')
const {cloudTarget, targets} = require('../cloud-target.cjs')
const {configuration, plan, verifyStamp} = require('../packaging.cjs')
const {version} = require('../package.json')

const hosts = [['darwin','arm64'],['darwin','x64'],['win32','x64'],['linux','x64']]
const packaged = pkg => cloudTarget({isPackaged:true,loadPackage:() => pkg})

test('only an exact beta stamp in a packaged app leaves production', () => {
  assert.equal(packaged({azarisCloudTarget:'beta'}),targets.beta)
  for (const value of [undefined,null,true,1,'','production','Beta','beta ','https://beta.azaris.ai',
    ['beta'],{name:'beta'},new String('beta')]) {
    assert.equal(packaged({azarisCloudTarget:value}),targets.production,String(value))
  }
  for (const pkg of [undefined,null,'beta',42,[],{},{azarisOfficialRelease:true},
    Object.create({azarisCloudTarget:'beta'})]) assert.equal(packaged(pkg),targets.production)
  assert.equal(cloudTarget({isPackaged:true,loadPackage() { throw Error('unreadable') }}),targets.production)
})

test('a development checkout never reads the stamp', () => {
  for (const isPackaged of [false,undefined,'true',1]) {
    assert.equal(cloudTarget({isPackaged,loadPackage:() => assert.fail('read package.json')}),targets.production)
  }
  assert.equal(Object.hasOwn(require('../package.json'),'azarisCloudTarget'),false)
})

test('the two targets are fixed and only beta imports profiles', () => {
  assert.deepEqual([targets.beta.origin,targets.production.origin],['https://beta.azaris.ai','https://azaris.ai'])
  assert.deepEqual([targets.beta.importProfiles,targets.production.importProfiles],[true,false])
  assert.throws(() => { 'use strict'; targets.beta.origin = 'https://example.org' },TypeError)
})

test('only the internal signed preview is stamped beta', () => {
  for (const [platform,arch] of hosts) {
    for (const mode of platform === 'darwin' ? ['preview','signed-preview','release'] : ['preview','release']) {
      const expected = mode === 'signed-preview' ? 'beta' : 'production'
      const config = configuration(mode,platform,arch)
      const p = plan(mode,platform,arch,version)
      assert.equal(config.extraMetadata.azarisCloudTarget,expected)
      assert.equal(packaged(config.extraMetadata).name,expected)
      assert.ok(config.files.includes('cloud-target.cjs'))
      const metadata = {version,...config.extraMetadata}
      verifyStamp(p,metadata)
      for (const change of [{azarisCloudTarget:undefined},{azarisCloudTarget:expected === 'beta' ? 'production' : 'beta'},
        {azarisOfficialRelease:!p.autoUpdate},{version:'0.0.1'}]) {
        assert.throws(() => verifyStamp(p,{...metadata,...change}),/wrong (release or Cloud|identity) stamp/)
      }
    }
  }
})

test('Cloud hosts live in one file and nothing external can choose one', () => {
  const read = file => readFileSync(join(__dirname,'..',file),'utf8')
  for (const file of ['main.cjs','cloud.cjs','picker/index.html','picker/picker.js','picker/preload.cjs']) {
    assert.doesNotMatch(read(file),/beta\.azaris\.ai/,file)
  }
  for (const file of ['main.cjs','cloud.cjs','cloud-target.cjs']) {
    assert.doesNotMatch(read(file),/process\.(env|argv)|commandLine/,file)
  }
})
