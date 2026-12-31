const {execFile, spawn} = require('node:child_process')
const {promisify} = require('node:util')
const {join, delimiter} = require('node:path')
const {existsSync, readFileSync} = require('node:fs')
const http = require('node:http')
const net = require('node:net')
const {compareVersions, parseVersion} = require('./versions.cjs')
const execute = promisify(execFile)

// The VM with Docker that the app brings (vm.cjs), once Azaris runs in it. Every
// docker command below then goes there. Null while the owner's own Docker is used.
let builtIn = null
const useVM = vm => { builtIn = vm }
const place = (cmd, args, options) => builtIn && cmd === 'docker' ? builtIn.command(args,options) : {cmd,args,options}
const exec = (cmd, args, options) => {
  const at = place(cmd,args,options)
  return execute(at.cmd,at.args,at.options)
}

const modes = ['local', 'live', 'replay']
const ports = {local:3211, live:3212, replay:3214}
const origin = port => 'http://127.0.0.1:' + port

// A local popup can request focus in the trusted picker, never a launch.
// Match the entire target including origin. No parameters or fragments.
function pickerTarget(raw, base) {
  return modes.find(mode => raw === base + '/__azaris/workspaces/' + mode)
}

// Keep the picker and native capabilities out of every workspace renderer.
function navigation(raw, base) {
  try {
    const url = new URL(raw)
    if (url.username || url.password) return 'deny'
    if (url.protocol === 'http:' && url.origin === base) return 'workspace'
    if (url.protocol === 'https:' && url.hostname) return 'external'
  } catch {}
  return 'deny'
}

const notAzaris = () => Object.assign(Error('Not a workspace'),{code:'NOT_AZARIS'})

function readJSON(port, route) {
  return new Promise((resolve, reject) => {
    const req = http.get(origin(port) + '/api/' + route, {agent:false}, res => {
      let body = ''
      res.setEncoding('utf8')
      res.on('error', reject)
      res.on('data', piece => {
        body += piece
        if (body.length > 65536) req.destroy(notAzaris())
      })
      res.on('end', () => {
        if (res.statusCode !== 200 || !res.headers['content-type']?.startsWith('application/json')) {
          reject(notAzaris())
          return
        }
        try { resolve(JSON.parse(body)) } catch { reject(notAzaris()) }
      })
    })
    const timer = setTimeout(() => req.destroy(Error('No response')), 4600)
    req.on('close', () => clearTimeout(timer))
    req.on('error', reject)
  })
}

// 'busy' is another program's answer. 'silent' is no answer at all, which is
// also what a workspace looks like while its container starts.
async function identify(port, read = readJSON) {
  try {
    const hello = await read(port,'hello').catch(err => {
      if (err.code !== 'NOT_AZARIS') throw err
    })
    if (/^azaris-community$/.test(hello?.app)) return modes.includes(hello.kind) ? hello.kind : 'busy'
    // Before sign-in links, a workspace answered these to anyone.
    const status = await read(port,'status')
    if (status.mode === 'replay' && status.managed === false && status.connected === true && status.configured === false) return 'replay'
    if (status.mode !== 'live' || status.managed !== true) return 'busy'
    const [roster,setup] = await Promise.all([read(port,'agents'), read(port,'setup')])
    if (roster.mode !== 'managed' || roster.agents?.[0]?.id !== 'default' || setup.managed !== true ||
        typeof setup.provider !== 'string' || !Array.isArray(setup.providers)) return 'busy'
    return setup.provider === 'ollama' ? 'local' : 'live'
  } catch (err) {
    if (err.code === 'ECONNREFUSED') return 'off'
    // HPE_: it answered, but not in HTTP.
    return err.code === 'NOT_AZARIS' || err.code?.startsWith('HPE_') ? 'busy' : 'silent'
  }
}

async function locate(mode, probe = identify) {
  if (mode !== 'local' && mode !== 'live') throw Error('Unknown workspace')
  const port = ports[mode]
  const found = await probe(port)
  if (found === mode) return {port}
  if (mode === 'live' && await probe(3210) === 'live') return {port:3210}
  if (found === 'silent') {
    throw Object.assign(Error('Port '+port+' isn’t answering yet. If Azaris is starting, wait a moment and try again.'),{code:'SILENT'})
  }
  if (found !== 'off') throw Error('Port '+port+' is in use. Check the service on that port and try again.')
  return null
}

// The workspace's version. '' is one from before sign-in links.
async function versionOf(port, read = readJSON) {
  try { return (await read(port,'hello')).version || '' } catch (err) {
    if (err.code === 'NOT_AZARIS') return ''
    throw err
  }
}

// Two nightly builds of one release count too. A release and a nightly build of
// it don't: a source checkout has the release's version long before it is out.
function newer(a, b) {
  const [x,y] = [a,b].map(version => parseVersion(version) ?? {release:'0.0.0', nightly:null})
  return (compareVersions(x.release,y.release) || (x.nightly && y.nightly ? x.nightly-y.nightly : 0)) > 0
}

// The address that opens a workspace. Anyone who can run Docker commands here
// can sign in, so this asks the container for a link that works once.
async function entrance(mode, port, hello, stateDir, run = exec) {
  const home = origin(port)+'/'
  const {version,signedIn} = await hello(origin(port)+'/api/hello')
  if (!version || signedIn) return home
  const code = await signInCode(mode,port,stateDir,run)
  return code ? origin(port)+'/enter#'+code : home // it explains how to sign in
}

/** A code that signs in once, or null. */
async function signInCode(mode, port, stateDir, run = mode === 'local' ? execute : exec) {
  const options = {env:dockerEnv(process.env,stateDir), windowsHide:true, timeout:20000}
  // Local publishes its port from another container.
  const where = mode === 'local'
    ? ['desktop-local','local'].map(name => ['--filter','label=com.docker.compose.project=azaris-community-'+name,'--filter','label=com.docker.compose.service=desktop'])
    : [['--filter','publish='+port]]
  try {
    for (const filter of where) {
      const id = (await run('docker',['ps','-q',...filter],options)).stdout.trim()
      if (!/^[0-9a-f]{12,64}$/.test(id)) continue
      const link = (await run('docker',['exec',id,'azaris','open-link'],options)).stdout.trim()
      const code = /^http:\/\/127\.0\.0\.1:\d+\/enter#([A-Za-z0-9_-]{43})$/.exec(link)
      if (code) return code[1]
    }
  } catch {}
  return null
}

// A quick look at launch. A slow or occupied port falls back to the welcome screen.
async function findRunning(mode, wait = 1500, find = locate) {
  let timer
  const slow = new Promise(resolve => { timer = setTimeout(resolve,wait,null) })
  try { return await Promise.race([find(mode),slow]) } catch { return null } finally { clearTimeout(timer) }
}

// Docker calls a container started before the server in it answers. Opened in
// between, the page fails to load. Not up in time, the caller finds out itself.
async function answering(mode, {find = locate, wait = 60_000, pause = 250} = {}) {
  for (const end = Date.now()+wait; Date.now() < end;) {
    if (await find(mode).catch(err => err.code !== 'SILENT')) return
    await new Promise(resolve => setTimeout(resolve,pause))
  }
}

// No Docker, provider keys, .env or inherited gateway settings in Replay.
// The child reports readiness only after binding the dedicated loopback port.
function startReplay(resources, onExit) {
  const exe = process.platform === 'win32' ? 'replay.exe' : 'replay'
  const child = spawn(join(resources,exe), [], {
    cwd:resources, windowsHide:true, stdio:['pipe','pipe','ignore'],
    env:{PORT:String(ports.replay), AZARIS_WEB_DIR:join(resources,'web'),
      ...(process.platform === 'win32' ? {SystemRoot:process.env.SystemRoot} : {})},
  })
  child.once('close', onExit)
  const ready = new Promise((resolve,reject) => {
    const fail = () => reject(Error('Replay could not start. Check that port 3214 is free.'))
    child.once('error',fail)
    child.once('close',fail)
    const timer = setTimeout(() => { child.kill(); fail() }, 10000)
    child.once('close',() => clearTimeout(timer))
    child.stdout.once('data',async data => {
      if (data.toString().trim() !== 'replay-ready' || await identify(ports.replay) !== 'replay') {
        child.kill()
        return fail()
      }
      clearTimeout(timer)
      resolve(ports.replay)
    })
  })
  return {ready, stop:() => child.stdin.end()}
}

function dockerEnv(source, stateDir) {
  const env = {COMPOSE_DISABLE_ENV_FILE:'1', AZARIS_LOCAL_STATE_DIR:stateDir, AZARIS_HOST_SYSTEM:'app-'+process.platform}
  for (const key of ['HOME','USER','USERPROFILE','SystemRoot','APPDATA','LOCALAPPDATA','TEMP','TMP','TMPDIR','PATH','XDG_RUNTIME_DIR','LANG','AZARIS_COMPUTER_ALLOW','DO_NOT_TRACK']) {
    if (source[key]) env[key] = source[key]
  }
  if (process.platform === 'darwin') {
    env.PATH = ['/opt/homebrew/bin','/usr/local/bin','/Applications/Docker.app/Contents/Resources/bin',
      join(env.HOME,'.docker/bin'),env.PATH].join(delimiter)
  }
  return env
}

const gigabyte = 2**30
const leastMemory = 3*gigabyte // Docker set to "4 GB" reports a little less

// Say which thing about Docker needs the owner, before anything is downloaded.
// mode is the workspace about to start. One that ran here before may go on with
// the memory it had.
async function checkDocker(mode, options, run = exec) {
  const ask = (args,timeout) => run('docker',args,{...options,timeout}).then(out => out.stdout.trim())
  let host
  try { host = await ask(['context','inspect','--format','{{(index .Endpoints "docker").Host}}'],10000) } catch (err) {
    throw Error(err?.code === 'ENOENT' ? 'Azaris needs Docker Desktop, which isn’t installed. Get it below, open it once, then try again.'
      : 'Docker isn’t answering. Open Docker Desktop, wait until it says it’s running, then try again.')
  }
  if (!/^(unix|npipe):\/\//.test(host)) throw Error('Docker is set to use another computer. Switch it back to this one, then try again.')
  let memory
  try { memory = Number(await ask(['info','--format','{{.MemTotal}}'],15000)) } catch {}
  if (!memory) throw Error('Docker isn’t running. Open Docker Desktop, wait until it says it’s running, then try again.')
  await ask(['compose','version','--short'],10000).catch(() => {
    throw Error('This copy of Docker has no Compose. Update Docker Desktop, then try again.')
  })
  if (mode && memory < leastMemory) {
    const kept = await ask(['volume','ls','-q','--filter','label=com.docker.compose.project=azaris-community-desktop-'+mode],10000).catch(() => '')
    if (kept) return
    throw Error('Docker has '+Math.max(1,Math.round(memory/gigabyte))+' GB of memory and Azaris needs at least 4 GB. '+
      'Raise it in Docker Desktop → Settings → Resources, then try again.')
  }
}

// Port 3213 takes WhatsApp's messages. Docker says nothing useful when another
// program has it.
const callbackPort = 3213
const answers = port => new Promise(resolve => {
  const socket = net.connect({port,host:'127.0.0.1'})
  const done = found => { clearTimeout(timer); socket.destroy(); resolve(found) }
  const timer = setTimeout(done,1500,false)
  socket.once('connect',() => done(true))
  socket.once('error',() => done(false))
})
async function checkCallbackPort(taken = answers) {
  if (await taken(callbackPort)) throw Error('Another program is using port '+callbackPort+', which Azaris needs. Close it, then try again.')
}

const stalled = 'A download stopped halfway. Check your internet connection, then try again. What is finished is kept.'
const canceled = () => Object.assign(Error('Canceled'),{code:'CANCELED'})
const silence = 15*60_000 // without a word from Docker, it is stuck

// Runs one command and tells report how many steps are done each time it says
// something. The words themselves go nowhere.
function runWatched(cmd, args, options, {report = () => {}, signal, failure, stalled = failure, limit = silence} = {}) {
  return new Promise((resolve,reject) => {
    if (signal?.aborted) return reject(canceled())
    const at = place(cmd,args,options)
    const child = spawn(at.cmd,at.args,{...at.options,stdio:['ignore','pipe','pipe']})
    const steps = new Set()
    let stuck = false, timer
    const heard = () => {
      clearTimeout(timer)
      timer = setTimeout(() => { stuck = true; child.kill() },limit)
    }
    const stop = () => child.kill()
    const end = error => {
      clearTimeout(timer)
      signal?.removeEventListener('abort',stop)
      if (!error) resolve()
      else reject(signal?.aborted ? canceled() : stuck ? Error(stalled) : error)
    }
    for (const stream of [child.stdout,child.stderr]) {
      stream.setEncoding('utf8')
      let rest = ''
      stream.on('data',text => {
        heard()
        const lines = (rest+text).split(/[\r\n]+/)
        rest = lines.pop().slice(-1000)
        for (const line of lines) {
          const step = /^#(\d+) (?:DONE|CACHED)/.exec(line)
          if (step) steps.add(step[1])
        }
        report(steps.size)
      })
    }
    heard()
    signal?.addEventListener('abort',stop,{once:true})
    child.once('error',() => end(Error(failure)))
    child.once('close',code => end(code === 0 ? null : Error(failure)))
  })
}

// Where a workspace that doesn't run yet should live. Whoever has a working
// Docker keeps using it. usedBefore: a workspace ran on this computer, so its
// chats are in the Docker it ran in, and an empty one must not take its place.
async function chooseEngine(vm, usedBefore, options, check = checkDocker) {
  if (builtIn || !vm) return
  if (vm.exists()) return useVM(vm)
  if (usedBefore) return
  try { await check('live',options) } catch { useVM(vm) }
}

// Starts or stops a workspace, or brings a running one up to this version.
// Resolves to {computer}: whether the agents' computer came up with it.
async function dockerAction(resources, stateDir, mode, action, {report, signal, vm, usedBefore} = {}) {
  if (!['local','live'].includes(mode) || !['start','stop','update'].includes(action) || action === 'update' && mode !== 'live') throw Error('Unknown action')
  const options = {cwd:join(resources,'runtime'), env:{...dockerEnv(process.env,stateDir),BUILDKIT_PROGRESS:'plain'}, windowsHide:true}
  if (mode === 'live' && action === 'start') await chooseEngine(vm,usedBefore,options)
  const own = mode === 'live' ? builtIn : null
  if (own && action === 'stop') {
    if (!await own.running()) return
    await own.bring(options.cwd,oursFrom(resources))
  } else if (own) {
    // Before the VM takes the port, or its own forward looks like another program.
    if (!await own.running()) await checkCallbackPort()
    report?.({building:true,steps:0})
    await own.start(runWatched,{signal,report:() => report?.({building:true,steps:0})})
    await own.bring(options.cwd,oursFrom(resources))
  } else await checkDocker(action !== 'stop' && mode,options,execute)
  // Use fixed arguments and bundled files only. Never relay command output to the UI.
  const local = mode === 'local'
  let cmd = 'docker'
  const args = ['compose','-f','compose.'+mode+'.yaml']
  if (action === 'stop') {
    if (local) args.push('--env-file',join(stateDir,'memory.env'))
    args.push('stop')
  } else if (local) {
    cmd = 'sh'
    if (process.platform === 'win32') {
      cmd = join(process.env.ProgramFiles,'Git','bin','sh.exe')
      if (!existsSync(cmd)) throw Error('Install Git for Windows to set up Local.')
    }
    args.splice(0,args.length,'scripts/local-memory.sh')
  } else {
    // One of ours that is still coming up has the port already.
    if (action === 'start' && !await runs('live',options)) await checkCallbackPort()
    let before = 0, done = 0
    const compose = rest => {
      const building = rest[0] === 'build'
      const tell = steps => { done = before+steps; report?.({building,steps:done}) }
      before = done
      tell(0)
      return runWatched(cmd,[...args,...rest],options,{signal:building ? signal : undefined, report:tell, ...(building && {stalled}),
        failure:building ? 'Docker couldn’t finish the setup. Check your internet connection and free disk space, then try again.'
          : own ? 'Azaris downloaded but didn’t start. Check that your disk has free space, then try again.'
            : 'Azaris downloaded but didn’t start. Restart Docker Desktop, check that your disk has free space, then try again.'})
    }
    const started = await startLive(compose,action === 'update' && await runs('computer',options))
    await answering('live')
    return started
  }
  await runWatched(cmd,args,options,{...(local && {limit:2*60*60_000}),
    failure:action === 'stop' ? own ? 'Azaris couldn’t be stopped. Try again.' : 'Docker couldn’t stop Azaris. Check that Docker Desktop is running, then try again.'
      : 'Docker couldn’t finish the setup. Check your internet connection and free disk space, then try again.'})
  // Gives the Mac its memory back. The workspace has stopped by now.
  if (own) await own.stop()
}

// Build first: a workspace that is running stays up if that fails. Without
// the agents' computer the app still works, with commands and files off. Both
// come from one build: an older computer never stays beside a new workspace.
// If it runs (keep), nothing changes. If not, it goes, and its files stay.
async function startLive(compose, keep = false) {
  await compose(['build','live'])
  const computer = await compose(['build','computer']).then(() => true,err => {
    if (keep || err?.code === 'CANCELED') throw err
    return false
  })
  if (!computer) await compose(['rm','-s','-f','computer']).catch(() => {})
  await compose(['up','-d','--wait','--no-build','live',...(computer ? ['computer'] : [])])
  return {computer}
}

const running = (service, options, run) => run('docker',['ps','-q','--filter','label=com.docker.compose.project=azaris-community-desktop-live',
  '--filter','label=com.docker.compose.service='+service,'--filter','status=running'],{...options,timeout:10000}).then(out => out.stdout.trim() !== '')
const runs = (service, options) => running(service,options,exec).catch(() => false)

// Whether this app's workspace runs without the agents' computer. Not when
// Docker doesn't say.
async function computerMissing(stateDir, run = exec) {
  const options = {env:dockerEnv(process.env,stateDir), windowsHide:true}
  try { return await running('live',options,run) && !await running('computer',options,run) } catch { return false }
}

// What a workspace was built from: prepare.mjs puts it on its containers.
const sourceLabel = 'ai.azaris.source'
const oursFrom = resources => new RegExp('^ +'+sourceLabel.replaceAll('.','\\.')+': "([0-9a-f]{64})"$','m')
  .exec(readFileSync(join(resources,'runtime','compose.live.yaml'),'utf8'))?.[1]
// Undefined when it doesn't run.
async function sourceOf(service, stateDir, run) {
  const {stdout} = await run('docker',['ps','--filter','label=com.docker.compose.project=azaris-community-desktop-live',
    '--filter','label=com.docker.compose.service='+service,'--filter','status=running','--format','source={{.Label "'+sourceLabel+'"}}'],
  {env:dockerEnv(process.env,stateDir), windowsHide:true, timeout:10000})
  return /^source=(.*)$/m.exec(stdout)?.[1].trim()
}

// Whether this app's workspace runs, and from other code than the app brings.
// Not when Docker doesn't say.
async function sourceDiffers(resources, stateDir, run = exec) {
  try {
    const ours = oursFrom(resources)
    if (!ours) return false
    const theirs = await sourceOf('live',stateDir,run)
    return theirs !== undefined && theirs !== ours
  } catch { return false }
}

// Sets up what learns from the chats, beside a workspace that already runs
// from the same code. It takes a minute or two and Azaris works without it,
// so nobody waits for it. Not set up, it is tried again at the next start.
async function startMemory(resources, stateDir, {signal, run = exec, watch = runWatched} = {}) {
  const ours = oursFrom(resources)
  if (!ours || await sourceOf('live',stateDir,run) !== ours || await sourceOf('memory',stateDir,run) === ours) return false
  const options = {cwd:join(resources,'runtime'), env:{...dockerEnv(process.env,stateDir),BUILDKIT_PROGRESS:'plain'}, windowsHide:true}
  await builtIn?.bring(options.cwd,ours)
  const compose = (args,rest) => watch('docker',['compose','-f','compose.live.yaml',...args],options,{failure:'Memory couldn’t be set up.',...rest})
  await compose(['build','memory'],{signal})
  if (signal?.aborted) throw canceled()
  await compose(['up','-d','--no-build','memory'])
  return true
}

module.exports = {useVM, chooseEngine, modes, origin, ports, pickerTarget, navigation, identify, locate, findRunning, answering, versionOf, newer, entrance, signInCode, startReplay, startLive, dockerEnv, checkDocker, checkCallbackPort, runWatched, computerMissing, sourceLabel, sourceDiffers, startMemory, dockerAction}
