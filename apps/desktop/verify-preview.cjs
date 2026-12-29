// Validate the packaged app from the native preview job, before artifact upload.
'use strict'
const assert = require('node:assert/strict')
const {execFileSync} = require('node:child_process')
const {readFileSync} = require('node:fs')
const {join} = require('node:path')
const {extractFile} = require('@electron/asar')
const {plan,packagedResources} = require('./packaging.cjs')
const {verifyPackage} = require('./verify-package.cjs')
const target = plan('preview',process.platform,process.arch,require('./package.json').version)
const resources = join(__dirname,packagedResources(target))
const archive = join(resources,'app.asar')
const metadata = JSON.parse(extractFile(archive,'package.json'))
assert.equal(metadata.azarisOfficialRelease,false)
assert.equal(metadata.azarisCloudTarget,'production')
for (const file of ['index.js','LICENSE','package.json']) {
  assert.deepEqual(extractFile(archive,join('node_modules','lazy-val',file)),
    readFileSync(join(__dirname,'vendor/lazy-val',file)),file)
}
verifyPackage(target).then(() => {
  execFileSync(process.execPath,[join(__dirname,'smoke.cjs'),join(resources,'community')],{stdio:'inherit'})
  console.log('Verified packaged '+target.target+' preview '+target.version)
}).catch(error => { console.error(error); process.exitCode = 1 })
