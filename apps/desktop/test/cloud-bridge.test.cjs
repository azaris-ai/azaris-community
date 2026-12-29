const {test} = require('node:test')
const assert = require('node:assert/strict')
const {EventEmitter} = require('node:events')
const {readFileSync} = require('node:fs')
const {join} = require('node:path')
const {createCloudBridge, channels} = require('../cloud-bridge.cjs')

function setup() {
  const handlers = new Map()
  const ipcMain = Object.assign(new EventEmitter(),{
    handle(name,fn) { assert.ok(!handlers.has(name)); handlers.set(name,fn) }, removeHandler:name => handlers.delete(name),
  })
  const bridge = createCloudBridge({ipcMain,trusts:event => event.good === true})
  const groups = good => { const event = {good}; ipcMain.emit(channels.groups,event); return event.returnValue }
  return {bridge,handlers,groups}
}

test('a page sees only the registered groups, and only Cloud’s own page sees any',async () => {
  const {bridge,handlers,groups} = setup()
  assert.deepEqual(groups(true),[])
  bridge.handle('updates',{'web-update:get':() => 'state'})
  bridge.handle('offer',{'web-offer:get':() => ({available:true}),'web-offer:accept':value => value})
  assert.deepEqual(groups(true),['updates','offer'])
  assert.equal(groups(false),null)
  assert.equal(await handlers.get('web-update:get')({good:true}),'state')
  assert.equal(await handlers.get('web-offer:accept')({good:true},7),7)
  // Checked on every call, not only when the page loads.
  assert.equal(await handlers.get('web-offer:accept')({good:false},7),null)
  bridge.withdraw('offer')
  assert.deepEqual(groups(true),['updates'])
  assert.deepEqual([...handlers.keys()],['web-update:get'])
  bridge.withdraw('offer')
})

test('a group registers once, under a known name and with its own channels only',() => {
  const {bridge,groups} = setup()
  assert.throws(() => bridge.handle('shell',{}),/Unknown/)
  assert.throws(() => bridge.handle('constructor',{}),/Unknown/)
  assert.throws(() => bridge.handle('mac',{'web-hosting:install':() => {}}),/outside/)
  assert.throws(() => bridge.handle('mac',{'settings:update':() => {}}),/outside/)
  assert.deepEqual(groups(true),[])
  bridge.handle('mac',{'web-mac:get':() => {}})
  assert.throws(() => bridge.handle('mac',{'web-mac:get':() => {}}),/Unknown/)
})

test('the shell and the preload use the same channel names',() => {
  const ipc = readFileSync(join(__dirname,'../mac/src/shared/ipc.ts'),'utf8')
  const theirs = new Set([...ipc.matchAll(/^ {2}(web\w+): "([^"]+)"/gm)].map(match => match[2]))
  const shared = [...theirs].filter(name => /^web-(bridge|update|notify|offer|place):/.test(name))
  assert.deepEqual(Object.values(channels).sort(),shared.sort())
})
