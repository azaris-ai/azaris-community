const assert = require('node:assert/strict')
const test = require('node:test')
const {forbiddenSwitch} = require('../launch-guard.cjs')
const exe = '/Applications/Azaris Desktop.app/Contents/MacOS/Azaris Desktop'

test('a normal launch passes',() => {
  for (const args of [[],['-psn_0_12345'],['--inspector-ui'],['azaris-desktop://signin']]) assert.equal(forbiddenSwitch([exe,...args]),null)
  assert.equal(forbiddenSwitch(['--inspect']),null)
})

test('debugger and scripting switches are named, without their value',() => {
  for (const arg of ['--inspect','--inspect-brk=9229','--inspect-port=0','--remote-debugging-port=9222','--remote-debugging-pipe',
    '--remote-debugging-address=0.0.0.0','--remote-allow-origins=*','--js-flags=--allow-natives-syntax']) {
    assert.equal(forbiddenSwitch([exe,'--other',arg]),arg.split('=')[0])
  }
})
