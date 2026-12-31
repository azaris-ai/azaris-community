const {test} = require('node:test')
const assert = require('node:assert/strict')
const {createServer} = require('node:http')
const {once} = require('node:events')
const {navigation,identify,locate,dockerEnv,versionOf,newer,entrance,startLive,checkDocker,checkCallbackPort,runWatched,computerMissing,sourceLabel,sourceDiffers,startMemory,origin} = require('../runtime.cjs')

test('workspace pages stay local and only HTTPS links leave the app', () => {
  const base = 'http://127.0.0.1:3211'
  assert.equal(navigation(base+'/?talk=1',base),'workspace')
  assert.equal(navigation('https://account.example.org/path',base),'external')
  for (const url of ['https://user@example.org',base+'@example.org','http://localhost:3211',
    'http://127.0.0.1:3210','javascript:void(0)','file:///tmp/','data:text/html,x','custom:open','about:blank','']) {
    assert.equal(navigation(url,base),'deny',url)
  }
})

test('distinguish an Ollama workspace from Live, Replay and an external gateway', async () => {
  const data = {
    status:{mode:'live',managed:true,connected:false,configured:false},
    agents:{mode:'managed',agents:[{id:'default'}]},
    setup:{managed:true,provider:'',providers:[]},
  }
  const read = async (_port,route) => {
    if (!data[route]) throw Object.assign(Error(),{code:'NOT_AZARIS'})
    return data[route]
  }
  assert.equal(await identify(3212,read),'live')
  data.setup.provider = 'ollama'
  assert.equal(await identify(3211,read),'local')
  data.status.managed = false
  assert.equal(await identify(3211,read),'busy')
  data.status = {mode:'replay',connected:true,managed:false,configured:false}
  assert.equal(await identify(3214,read),'replay')
  data.status.configured = true
  assert.equal(await identify(3214,read),'busy')
  // A newer workspace says who it is before anyone signs in, and nothing else.
  for (const kind of ['live','local','replay']) {
    assert.equal(await identify(3212,async () => ({app:'azaris-community',kind,version:'0.7.0',signedIn:false})),kind)
  }
  assert.equal(await identify(3212,async () => ({app:'azaris-community',kind:'external'})),'busy')
  assert.equal(await versionOf(3212,read),'')
})

test('a port that never answers is not called another app',async t => {
  // What a container's published port does before the server inside listens.
  let hello = ''
  const server = require('node:net').createServer(socket => socket.on('error',()=>{}) && (hello ? socket.end(hello) : socket.destroy())).listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(()=>server.close())
  assert.equal(await identify(server.address().port),'silent')
  hello = 'SSH-2.0-other\r\n'
  assert.equal(await identify(server.address().port),'busy')
})

test('probe never follows a redirect to an unrelated service',async t => {
  const paths = []
  const server = createServer((req,res) => {
    paths.push(req.url)
    res.writeHead(302,{Location:'/other'})
    res.end()
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(()=>server.close())
  assert.equal(await identify(server.address().port),'busy')
  assert.deepEqual(paths,['/api/hello','/api/status'])
})

test('reuse Live from a source checkout and refuse occupied ports', async () => {
  const probe = responses => async port => responses[port] || 'off'
  assert.deepEqual(await locate('live',probe({3210:'live'})),{port:3210})
  assert.deepEqual(await locate('live',probe({3210:'live',3212:'live'})),{port:3212})
  assert.deepEqual(await locate('local',probe({3211:'local'})),{port:3211})
  assert.equal(await locate('live',probe({3210:'replay'})),null)
  await assert.rejects(locate('local',probe({3211:'live'})))
  await assert.rejects(locate('live',probe({3212:'busy'})),/in use/)
  await assert.rejects(locate('live',probe({3212:'silent'})),{code:'SILENT'})
  await assert.rejects(locate('external',probe({})))
})

test('desktop builds omit shell tokens and compose overrides', () => {
  const env = dockerEnv({
    PATH:'/usr/bin', HOME:'/tmp', DOCKER_HOST:'tcp://example.org', COMPOSE_FILE:'other',
    COMPOSE_PROJECT_NAME:'something-else', OPENAI_API_KEY:'fixture', HERMES_BASE_URL:'https://example.org',
    LOCAL_DB_PASSWORD:'fixture', AZARIS_CUSTOM_BASE_URL:'https://example.org',
  },'/tmp/test-state')
  assert.equal(env.COMPOSE_DISABLE_ENV_FILE,'1')
  assert.equal(env.AZARIS_LOCAL_STATE_DIR,'/tmp/test-state')
  assert.equal(env.HOME,'/tmp')
  assert.equal(env.AZARIS_HOST_SYSTEM,'app-'+process.platform)
  assert.equal(Object.keys(env).length,5)
  assert.equal(dockerEnv({HOME:'/tmp',AZARIS_COMPUTER_ALLOW:'192.168.1.20:80'},'/x').AZARIS_COMPUTER_ALLOW,'192.168.1.20:80')
  assert.equal(dockerEnv({HOME:'/tmp',DO_NOT_TRACK:'1'},'/x').DO_NOT_TRACK,'1')
})

test('the launch check gives up on slow or occupied ports',async () => {
  const {findRunning} = require('../runtime.cjs')
  assert.deepEqual(await findRunning('live',50,async () => ({port:3212})),{port:3212})
  assert.equal(await findRunning('live',50,async () => { throw Error('in use') }),null)
  assert.equal(await findRunning('live',5,() => new Promise(() => {})),null)
})

test('a workspace opens only once its server answers',async () => {
  const {answering} = require('../runtime.cjs')
  const silent = Object.assign(Error('not yet'),{code:'SILENT'})
  const run = async (answers,wait = 1000) => {
    let asked = 0
    await answering('live',{wait, pause:1, find:async mode => {
      assert.equal(mode,'live')
      const answer = answers[Math.min(asked++,answers.length-1)]
      if (answer instanceof Error) throw answer
      return answer
    }})
    return asked
  }
  assert.equal(await run([{port:3212}]),1)
  assert.equal(await run([null,silent,silent,{port:3212}]),4,'refused, then no answer, then up')
  assert.equal(await run([silent,Error('in use')]),2,'another program has the port: waiting won\u2019t help')
  assert.ok(await run([silent],30) > 1,'it gives up without an error')
})

test('a newer version is newer by number',() => {
  for (const [a,b] of [['0.7.0','0.6.11'],['0.6.12','0.6.11'],['1.0.0','0.9.9'],['0.6.11',''],
    ['0.9.0-nightly.41','0.8.12'],['0.9.0-nightly.41','0.9.0-nightly.9'],['0.9.1-nightly.42','0.9.0'],['0.9.1','0.9.0-nightly.41']]) {
    assert.ok(newer(a,b),a+' '+b)
    assert.ok(!newer(b,a),b+' '+a)
  }
  assert.ok(!newer('0.6.11','0.6.11'))
  // A checkout says 0.9.0 before that is out, so what it contains decides.
  assert.ok(!newer('0.9.0','0.9.0-nightly.41') && !newer('0.9.0-nightly.41','0.9.0'))
})

test('opening a workspace signs in with a link from its own container',async () => {
  const code = 'a'.repeat(43)
  const asked = []
  const docker = answers => async (cmd,args) => {
    asked.push([cmd,...args])
    return {stdout:answers.shift() ?? ''}
  }
  const hello = answer => async url => { assert.equal(url,origin(3212)+'/api/hello'); return answer }
  const link = 'http://127.0.0.1:3212/enter#'+code
  assert.equal(await entrance('live',3212,hello({version:'0.7.0',signedIn:false}),'/x',docker(['0123456789ab\n',link+'\n'])),link)
  assert.deepEqual(asked,[['docker','ps','-q','--filter','publish=3212'],['docker','exec','0123456789ab','azaris','open-link']])
  // Signed in already, or from before sign-in links: nothing to ask Docker.
  for (const answer of [{version:'0.7.0',signedIn:true},{}]) {
    assert.equal(await entrance('live',3212,hello(answer),'/x',() => assert.fail('unexpected Docker request')),origin(3212)+'/')
  }
  // Two containers, none, a strange answer, or no Docker: the page explains.
  for (const answers of [['0123456789ab\n0123456789ac'],[''],['0123456789ab','http://example.org/enter#'+code],['0123456789ab','javascript:alert(1)']]) {
    assert.equal(await entrance('live',3212,hello({version:'0.7.0'}),'/x',docker(answers)),origin(3212)+'/')
  }
  assert.equal(await entrance('live',3212,hello({version:'0.7.0'}),'/x',async () => { throw Error() }),origin(3212)+'/')
})

test('Azaris starts without the agents\u2019 computer, and never stops before a build is ready',async () => {
  const run = async (broken,keep = false,error = Error('no')) => {
    const ran = []
    const got = await startLive(async args => { ran.push(args.join(' ')); if (broken.includes(args.join(' '))) throw error },keep).catch(() => 'failed')
    return [...ran,got === 'failed' ? got : got.computer]
  }
  assert.deepEqual(await run([]),['build live','build computer','up -d --wait --no-build live computer',true])
  assert.deepEqual(await run(['build computer']),['build live','build computer','rm -s -f computer','up -d --wait --no-build live',false])
  assert.deepEqual(await run(['build live']),['build live','failed'])
  // An older computer that runs can't stay beside a new workspace, and a
  // canceled setup starts nothing.
  assert.deepEqual(await run(['build computer'],true),['build live','build computer','failed'])
  assert.deepEqual(await run(['build computer'],false,Object.assign(Error(),{code:'CANCELED'})),['build live','build computer','failed'])
})

test('a missing computer is only reported when Docker is sure',async () => {
  const docker = (live,computer) => async (_cmd,args) => ({stdout:args.some(a => a.endsWith('service=live')) ? live : computer})
  assert.equal(await computerMissing('/x',docker('abc\n','')),true)
  assert.equal(await computerMissing('/x',docker('abc\n','def\n')),false)
  assert.equal(await computerMissing('/x',docker('','')),false)
  assert.equal(await computerMissing('/x',async () => { throw Error('no Docker') }),false)
})

test('a workspace built from other code is noticed, but only when Docker is sure',async t => {
  const {mkdtempSync,mkdirSync,writeFileSync,rmSync} = require('node:fs')
  const {join} = require('node:path')
  const dir = mkdtempSync(join(require('node:os').tmpdir(),'azaris-source-'))
  t.after(() => rmSync(dir,{recursive:true}))
  mkdirSync(join(dir,'runtime'))
  const bring = text => writeFileSync(join(dir,'runtime','compose.live.yaml'),text)
  const [a,b] = ['a'.repeat(64),'b'.repeat(64)]
  bring('services:\n  live:\n    labels:\n      '+sourceLabel+': "'+a+'"\n')
  const says = stdout => sourceDiffers(dir,'/x',async () => ({stdout}))
  assert.equal(await says('source='+a+'\n'),false)
  assert.equal(await says('source='+b+'\n'),true)
  assert.equal(await says('source=\n'),true,'one from before the label')
  assert.equal(await says(''),false,'none runs')
  assert.equal(await sourceDiffers(dir,'/x',async () => { throw Error('no Docker') }),false)
  bring('services:\n')
  assert.equal(await says('source='+b+'\n'),false)
})

test('memory is set up beside this app\u2019s own workspace, once, and never after a stop',async t => {
  const {mkdtempSync,mkdirSync,writeFileSync,rmSync} = require('node:fs')
  const {join} = require('node:path')
  const dir = mkdtempSync(join(require('node:os').tmpdir(),'azaris-memory-'))
  t.after(() => rmSync(dir,{recursive:true}))
  mkdirSync(join(dir,'runtime'))
  const [a,b] = ['a'.repeat(64),'b'.repeat(64)]
  writeFileSync(join(dir,'runtime','compose.live.yaml'),'      '+sourceLabel+': "'+a+'"\n')
  const set = async (live,memory,{signal,during = () => {}} = {}) => {
    const ran = []
    const got = await startMemory(dir,'/x',{signal,
      run:async (_cmd,args) => { const of = args.some(x => x.endsWith('service=live')) ? live : memory; return {stdout:of === undefined ? '' : 'source='+of+'\n'} },
      watch:async (_cmd,args) => { ran.push(args.slice(3).join(' ')); during() }}).catch(error => error.code)
    return [got,...ran]
  }
  const both = [true,'build memory','up -d --no-build memory']
  assert.deepEqual(await set(a),both)
  assert.deepEqual(await set(a,b),both,'one from before an update')
  assert.deepEqual(await set(a,a),[false],'it runs already')
  assert.deepEqual(await set(undefined),[false],'the workspace has stopped')
  assert.deepEqual(await set(b),[false],'the workspace is from other code')
  const stop = new AbortController()
  assert.deepEqual(await set(a,undefined,{signal:stop.signal,during:() => stop.abort()}),['CANCELED','build memory'])
})

test('another program on the callback port is named',async () => {
  await assert.rejects(checkCallbackPort(async port => port === 3213),/port 3213/)
  await checkCallbackPort(async () => false)
})

test('a build tells how many steps are done, ends when nothing comes any more, and can be canceled',async () => {
  const node = (code,more) => runWatched(process.execPath,['-e',code],{},{failure:'failed',stalled:'stalled',...more})
  const seen = []
  await node("console.error('#1 [live 1/2] FROM x\\n#1 DONE 0.1s\\n#2 CACHED');setTimeout(()=>console.log('#3 DONE 1s\\n#2 DONE 0s'),50)",{report:steps => seen.push(steps)})
  assert.equal(seen.at(-1),3)
  await assert.rejects(node('process.exit(3)'),/failed/)
  await assert.rejects(node('setTimeout(()=>{},60000)',{limit:300}),/stalled/)
  const stop = new AbortController()
  const canceled = assert.rejects(node("console.log('x');setTimeout(()=>{},60000)",{signal:stop.signal,report:() => stop.abort()}),{code:'CANCELED'})
  await canceled
  await assert.rejects(node('0',{signal:stop.signal}),{code:'CANCELED'})
})

test('a Docker problem is named before anything starts',async () => {
  const local = 'unix:///var/run/docker.sock', plenty = String(8*2**30)
  const check = (answers,mode = 'live') => {
    const asked = []
    return checkDocker(mode,{},async (_cmd,args) => {
      asked.push(args[0])
      const answer = answers[args[0]] ?? (args[0] === 'volume' ? '' : '2.40.0')
      if (answer instanceof Error) throw answer
      return {stdout:answer+'\n'}
    }).then(() => asked)
  }
  const missing = Object.assign(Error('spawn docker ENOENT'),{code:'ENOENT'})
  assert.deepEqual(await check({context:local,info:plenty}),['context','info','compose'])
  await assert.rejects(check({context:missing}),/isn’t installed/)
  await assert.rejects(check({context:'tcp://192.0.2.1:2375'}),/another computer/)
  await assert.rejects(check({context:local,info:Error('cannot connect')}),/isn’t running/)
  await assert.rejects(check({context:local,info:'0'}),/isn’t running/)
  await assert.rejects(check({context:local,info:plenty,compose:Error('unknown command')}),/no Compose/)
  await assert.rejects(check({context:local,info:String(2.0e9)}),/has 2 GB of memory.*at least 4 GB/)
  // Docker set to 4 GB reports a little less, and stopping needs no memory.
  await check({context:local,info:String(3.9*2**30-3e8)})
  await check({context:local,info:String(2.0e9)},false)
  // A workspace that ran here before is not locked out by an update.
  await check({context:local,info:String(2.0e9),volume:'azaris-community-desktop-live_azaris-live-data'})
})
