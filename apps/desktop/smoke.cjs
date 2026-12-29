// Check the distributable sidecar, with no Docker or external services.
const assert = require('node:assert/strict')
const {join, resolve} = require('node:path')
const {statSync,readFileSync} = require('node:fs')
const {once} = require('node:events')
const {EventEmitter} = require('node:events')
const {startReplay,identify,origin,ports} = require('./runtime.cjs')

async function check() {
  const resources = resolve(process.argv[2] || join(__dirname,'dist/resources'))
  for (const name of ['THIRD_PARTY_NOTICES.md','Go-LICENSE.txt','Electron-LICENSE.txt','LICENSES.chromium.html','npm-licenses.txt']) {
    assert.ok(statSync(join(resources,'notices',name)).size > 0, 'Missing notice '+name)
  }
  const license = readFileSync(join(resources,'notices','Azaris-LICENSE.txt'))
  assert.ok(license.includes('“Commons Clause” License Condition v1.0'))
  for (const file of ['runtime/LICENSE','runtime/packages/ui/LICENSE','web/LICENSE.txt']) {
    assert.deepEqual(readFileSync(join(resources,file)),license,'Wrong Community license in '+file)
  }
  for (const [notice,file] of [['TRADEMARKS.md','TRADEMARKS.md'],['Honcho-LICENSE','integrations/honcho/LICENSE'],
    ['Honcho-README.md','integrations/honcho/README.md']]) {
    assert.deepEqual(readFileSync(join(resources,'notices',notice)),readFileSync(join(resources,'runtime',file)))
  }
  if (process.platform === 'darwin') {
    for (const framework of ['Squirrel.Mac','Mantle','ReactiveObjC']) {
      assert.ok(statSync(join(resources,'notices/mac',framework+'-LICENSE.txt')).size > 0)
    }
  }
  assert.ok(readFileSync(join(resources,'web/composio-LICENSE.txt'),'utf8').includes('Sampark Inc.'))
  for (const name of ['NOTICES.md','manifest.json']) {
    assert.deepEqual(readFileSync(join(resources,'web/provider-notices',name)),
      readFileSync(join(resources,'runtime/apps/web/public/provider-notices',name)))
  }
  const port = ports.replay
  const base = origin(port)
  assert.equal(await identify(port),'off','Close desktop Replay before running the smoke test')
  const lifetime = new EventEmitter()
  const exited = once(lifetime,'closed')
  const demo = startReplay(resources,() => lifetime.emit('closed'))
  try {
    assert.equal(await demo.ready,port)
    const second = startReplay(resources,()=>{})
    await assert.rejects(second.ready,/port 3214/)
    assert.equal(await identify(port),'replay')
    assert.match(await (await fetch(base)).text(),/<title>Azaris \| /)
    const sessionId = crypto.randomUUID()
    const response = await fetch(base+'/api/chat',{
      method:'POST',headers:{Origin:base,'Content-Type':'application/json'},
      body:JSON.stringify({sessionId,turnId:crypto.randomUUID(),message:'Who owns the second item?'}),
    })
    assert.equal(response.status,200)
    // The stream ends with the reply.
    const stream = await (await fetch(base+'/api/chat/stream?sessionId='+sessionId)).text()
    const events = stream.split('\n').filter(line=>line.startsWith('data:')).map(line=>JSON.parse(line.slice(5)))
    assert.equal(events.at(-1).type,'done')
    assert.match(events.at(-2).message.text,/Marcus Bell/)
  } finally {
    demo.stop()
    await exited
  }
  assert.equal(await identify(port),'off')
  console.log('Desktop Replay passed startup, occupied port, chat and shutdown checks.')
}
check().catch(error=>{console.error(error);process.exitCode=1})
