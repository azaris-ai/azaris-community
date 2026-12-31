const {test} = require('node:test')
const assert = require('node:assert/strict')
const {createHash, randomBytes} = require('node:crypto')
const {existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} = require('node:fs')
const {createServer} = require('node:http')
const {tmpdir} = require('node:os')
const {join} = require('node:path')
const {bundledLima, createVM, download, sizeFor, template} = require('../vm.cjs')
const {checkDocker, chooseEngine, dockerAction, runWatched, useVM} = require('../runtime.cjs')

test('only a Mac that can run the VM is offered it',() => {
  const mac = {packaged:true, resourcesPath:'/r', platform:'darwin', arch:'arm64', release:'25.3.0', exists:() => true}
  assert.equal(bundledLima(mac),'/r/host/lima/bin/limactl')
  for (const other of [{platform:'linux'},{platform:'win32'},{arch:'x64'},{release:'21.6.0'},{exists:() => false}]) {
    assert.equal(bundledLima({...mac,...other}),null,JSON.stringify(Object.keys(other)))
  }
})

test('the VM shares no folder and only the workspace’s two ports',() => {
  const vm = JSON.parse(template(sizeFor(16*2**30,8)))
  assert.deepEqual(vm.mounts,[])
  assert.match(vm.images[0].digest,/^sha256:[0-9a-f]{64}$/)
  assert.deepEqual(vm.portForwards.filter(rule => !rule.ignore).map(rule => [rule.hostIP,rule.hostPort]),[['127.0.0.1',3212],['127.0.0.1',3213]])
  assert.deepEqual(vm.portForwards.slice(2).map(rule => [rule.guestIP,rule.ignore]),[['127.0.0.1',true],['0.0.0.0',true]])
  assert.equal(vm.hostResolver.hosts['host.docker.internal'],'host.lima.internal')
  assert.deepEqual([8,16,64].map(gb => sizeFor(gb*2**30,10).memory),[4,5,8])
})

test('a Docker command runs in the VM, without the Mac’s own variables',() => {
  const vm = createVM({limactl:'/l', home:'/nowhere'})
  const {cmd,args,options} = vm.command(['ps','-q'],{timeout:5, env:{PATH:'/mac', HOME:'/Users/x', DO_NOT_TRACK:'1', OPENAI_API_KEY:'fixture'}})
  assert.deepEqual([cmd,...args],['/l','shell','--workdir=/','vm','sudo','env','DO_NOT_TRACK=1','docker','ps','-q'])
  assert.equal(options.timeout,5)
  assert.equal(options.env.LIMA_HOME,'/nowhere')
  assert.equal(options.env.OPENAI_API_KEY,undefined)
})

test('a working Docker is kept, and a workspace never moves out of the Docker it is in',async t => {
  t.after(() => useVM(null))
  const home = mkdtempSync(join(tmpdir(),'azaris-vm-'))
  t.after(() => rmSync(home,{recursive:true}))
  const vm = {...createVM({limactl:'/l', home}), command:() => { throw Error('in the VM') }}
  const used = async (before,works) => {
    useVM(null)
    await chooseEngine(vm,before,{},async () => { if (!works) throw Error('no Docker') })
    // Nothing answers in this folder's PATH, so only where it asks shows.
    return checkDocker('stop',{env:{PATH:home}}).then(() => assert.fail('no Docker here'),
      error => error.message.includes('isn’t answering'))
  }
  assert.equal(await used(false,true),false,'Docker works')
  assert.equal(await used(true,false),false,'the workspace is in a Docker that is off')
  assert.equal(await used(false,false),true,'no Docker')
  mkdirSync(join(home,'vm'))
  writeFileSync(join(home,'vm/lima.yaml'),'')
  assert.equal(await used(true,true),true,'the workspace is in the VM, whatever is installed later')
})

test('stopping works in an app that was just opened, and gives the memory back',async t => {
  t.after(() => useVM(null))
  const resources = mkdtempSync(join(tmpdir(),'azaris-vm-'))
  t.after(() => rmSync(resources,{recursive:true}))
  mkdirSync(join(resources,'runtime'))
  writeFileSync(join(resources,'runtime/compose.live.yaml'),'      ai.azaris.source: "'+'a'.repeat(64)+'"\n')
  const did = []
  let running = true
  useVM({running:async () => running, bring:async (_from,source) => { did.push('bring '+source.length) }, stop:async () => { did.push('stop') },
    command:args => { did.push(args.join(' ')); return {cmd:process.execPath, args:['-e','0'], options:{}} }})
  await dockerAction(resources,'/x','live','stop')
  assert.deepEqual(did.splice(0),['bring 64','compose -f compose.live.yaml stop','stop'])
  running = false
  await dockerAction(resources,'/x','live','stop')
  assert.deepEqual(did,[],'it has stopped already')
})

test('a download goes on where a dead connection left it, and a wrong file is not kept',{skip:!existsSync('/usr/bin/curl')},async t => {
  const home = mkdtempSync(join(tmpdir(),'azaris-vm-'))
  t.after(() => rmSync(home,{recursive:true}))
  const body = randomBytes(300_000), from = []
  // Each connection sends 100 KB and then nothing, without closing.
  const server = createServer((request,response) => {
    const start = Number(/bytes=(\d+)-/.exec(request.headers.range)?.[1] || 0)
    from.push(start)
    response.writeHead(start ? 206 : 200,{'content-length':body.length-start, ...(start && {'content-range':`bytes ${start}-${body.length-1}/${body.length}`})})
    response.write(body.subarray(start,start+100_000))
    if (start+100_000 >= body.length) response.end()
  })
  await new Promise(resolve => server.listen(0,'127.0.0.1',resolve))
  t.after(() => { server.closeAllConnections(); server.close() })
  const file = join(home,'image')
  const get = {url:`http://127.0.0.1:${server.address().port}/`, file, size:body.length, failure:'no', pause:1, slow:1}
  const sha256 = createHash('sha256').update(body).digest('hex')
  await download(runWatched,{...get,sha256})
  assert.deepEqual(from,[0,100_000,200_000])
  assert.deepEqual(readFileSync(file),body)
  await assert.rejects(download(runWatched,{...get,sha256:'0'.repeat(64)}),/no/)
  assert.equal(existsSync(file),false)
  await assert.rejects(download(runWatched,{...get,sha256,url:'http://127.0.0.1:1/'}),/no/)
})
