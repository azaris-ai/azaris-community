// End-to-end offline rehearsal tests wiring REAL apps/desktop/main.cjs, cloud.cjs,
// updater.cjs and picker/index.html links through the isolated mock Electron harness.
// Complements cloud.test.cjs (unit) and switcher.test.cjs (stubbed cloud) without duplicating them.
'use strict'

const {test} = require('node:test')
const assert = require('node:assert/strict')
const http = require('node:http')
const https = require('node:https')
const net = require('node:net')
const tls = require('node:tls')
const {SCENARIOS} = require('../../../scripts/cloud_rehearsal.cjs')

for (const scenario of SCENARIOS) {
  test('rehearsal: ' + scenario.label, async t => {
    const deny = name => () => assert.fail('Offline Cloud rehearsal attempted network call: ' + name)
    t.mock.method(http, 'request', deny('http.request'))
    t.mock.method(http, 'get', deny('http.get'))
    t.mock.method(https, 'request', deny('https.request'))
    t.mock.method(https, 'get', deny('https.get'))
    t.mock.method(net, 'connect', deny('net.connect'))
    t.mock.method(tls, 'connect', deny('tls.connect'))
    if (typeof globalThis.fetch === 'function') {
      t.mock.method(globalThis, 'fetch', deny('fetch'))
    }
    await scenario.run()
  })
}
