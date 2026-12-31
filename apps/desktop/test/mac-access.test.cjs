// Turning Mac access on, run through the real main.cjs, cloud.cjs and
// cloud-bridge.cjs with fake Electron and a fake Mac module.
const {test} = require('node:test')
const assert = require('node:assert/strict')
const {EventEmitter} = require('node:events')
const {existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync} = require('node:fs')
const {tmpdir} = require('node:os')
const {join} = require('node:path')
const {runInNewContext} = require('node:vm')
const macAccess = require('../mac-access.cjs')
const runtime = require('../runtime.cjs')
const updaterModule = require('../updater.cjs')
const {channels} = require('../cloud-bridge.cjs')
const {fakeWindows} = require('./fake-window.cjs')

const desktop = join(__dirname,'..')
const prod = 'https://azaris.ai'
const socket = '/Library/Application Support/Azaris Host/run/azarisd.sock'
const pairedState = {paired:{device_id:'d1',account_email:'owner@example.com'},settings:{terminal:true}}
const flush = async () => { for (let i = 0; i < 12; i++) await new Promise(setImmediate) }

function boot(t, {official = true, platform = 'darwin', arch = 'arm64', folder = {}, module = {}, hosted = false, built = true, me = {id:'u1'}, answers = [0], update, links = [], before = () => {}} = {}) {
  const dir = mkdtempSync(join(tmpdir(),'mac-access-'))
  t.after(() => rmSync(dir,{recursive:true,force:true}))
  for (const [name,value] of Object.entries(folder)) {
    if (value === null) mkdirSync(join(dir,name),{recursive:true})
    else writeFileSync(join(dir,name),typeof value === 'string' ? value : JSON.stringify(value))
  }
  before(dir)
  const {natives,views:windows,BaseWindow,View} = fakeWindows()
  const parents = [], handlers = new Map(), asked = [], errors = [], calls = [], menus = [], timers = [], updates = [], badges = []
  let host, local, exited
  const s = Object.assign(new EventEmitter(),{
    getUserAgent:() => 'Chrome/152.0.0.0', setUserAgent() {}, setPermissionRequestHandler() {}, setPermissionCheckHandler() {}, async clearData() {}, async clearAuthCache() {},
    setDevicePermissionHandler() {}, setDisplayMediaRequestHandler() {}, webRequest:{onBeforeRequest() {}},
    protocol:{isProtocolHandled:() => false,handle() {}},
    async fetch(url) { calls.push('fetch '+url); return {ok:me !== null,json:async () => me} },
  })
  class Window extends View {
    constructor(options) {
      super(options)
      this.loads = []
      const frame = {url:''}
      Object.assign(this.webContents,{
        mainFrame:frame, sent:[], getURL:() => frame.url, send(...args) { this.sent.push(args) },
        getUserAgent:() => 'Electron', setUserAgent() {}, setWindowOpenHandler() {}, reload:() => calls.push('reload'),
        loadURL:async url => { this.loads.push(url); frame.url = url; this.webContents.emit('did-navigate',{},url) },
      })
    }
  }
  const app = Object.assign(new EventEmitter(),{
    isPackaged:true, name:'', setName(name) { this.name = name }, setAppUserModelId() {}, isDefaultProtocolClient:() => true, focus() {},
    getVersion:() => '1.2.3', getPath:() => dir, isReady:() => true, isInApplicationsFolder:() => true, quit:() => { calls.push('quit'); quit() }, exit:code => { exited = code },
    requestSingleInstanceLock:() => true, setBadgeCount:count => badges.push(count),
    whenReady:() => ({then(fn) { for (const link of links) app.emit('open-url',{preventDefault() {}},link); fn() }}),
  })
  function quit() {
    let off = false
    app.emit('before-quit',{preventDefault:() => { off = true }})
    if (!off) app.emit('will-quit')
  }
  const ipcMain = Object.assign(new EventEmitter(),{handle:(name,fn) => handlers.set(name,fn),removeHandler:name => handlers.delete(name)})
  const electron = {app, BaseWindow, WebContentsView:Window, ipcMain,
    dialog:{showMessageBox:async (...args) => { asked.push(args.at(-1)); parents.push(args.length > 1 ? args[0] : null); return {response:answers.shift() ?? 0} },showMessageBoxSync:() => assert.fail('unexpected question'),showErrorBox:(...args) => errors.push(args)},
    shell:{openExternal:async () => {}}, protocol:{registerSchemesAsPrivileged() {}}, session:{fromPartition:() => s},
    screen:{getAllDisplays:() => []}, systemPreferences:{}, Notification:class { static isSupported() { return false } },
    Menu:{buildFromTemplate:template => template,setApplicationMenu:menu => menus.push(menu)},
  }
  const fake = {
    watchForCrashes:options => calls.push(['watch',options]),
    handOffToLoginAgent:() => { calls.push('hand off'); return module.handOff === true },
    takeSilentUpdateMark:() => module.quiet === true,
    createMacAccess(given) {
      host = given
      return {
        async start(options) {
          calls.push(['start',options])
          if (module.fails) throw Error('no key')
          given.cloud.handle('mac',{'web-mac:get':() => 'settings'})
          given.cloud.handle('hermes',{'web-hermes:find':() => null})
          if (given.canHost) given.cloud.handle('hosting',{'web-hosting:get':() => null})
        },
        stop:() => calls.push('stop'), arrived:url => calls.push('arrived '+url), activated:() => calls.push('activated'),
        menu:() => ({status:'Connected',connected:true,paused:false}), setPaused:on => calls.push('pause '+on),
        openActivity:() => calls.push('activity'), openSettings:() => calls.push('settings'), openLink:async url => calls.push('link '+url),
        confirmRestart:async () => true,
      }
    },
    createLocalAccess(given) {
      local = given
      const answer = name => (...args) => { calls.push(['local '+name,...args]); return {status:'Connected',from:name} }
      return {
        async start() { calls.push('local start'); if (module.localFails) throw Error('no keychain') },
        handlers:Object.fromEntries(['get','update','add-folder','remove-folder','revoke-rule','set-auto-send','activity','open-permission','connect'].map(name => ['web-mac:'+name,answer(name)])),
        origin:() => module.localAt === undefined ? runtime.origin(runtime.ports.live) : module.localAt,
        stop:() => calls.push('local stop'), nudge:() => calls.push('local nudge'), activated() {}, busy:() => module.busy === true,
        menu:() => ({status:'Connected',paused:false}), setPaused:on => calls.push('local pause '+on), openLink:async url => calls.push('local link '+url),
      }
    },
  }
  const exists = path => path === socket ? hosted : path.endsWith('dist/mac/main.js') ? built : existsSync(path)
  const load = () => { calls.push('load'); return fake }
  const access = {createMacAccess:deps => macAccess.createMacAccess({...deps,exists,load}),
    createLocalAccess:deps => macAccess.createLocalAccess({...deps,exists,load})}
  const stamp = {azarisOfficialRelease:official,azarisCloudTarget:'production'}
  const updater = {...updaterModule,createUpdater:deps => {
    updates.push(deps)
    return {state:() => update ?? {kind:'idle'},menuItems:() => [],workspaceOpened:mode => calls.push('updates '+mode),stop() {},offerMoveOnce:() => calls.push('offer move'),
      readySince:() => null,checkIfStale() {},install:async options => { calls.push(['install',options]); return true }}
  }}
  runInNewContext(readFileSync(join(desktop,'main.cjs'),'utf8'),{
    process:{...process,platform,arch,argv:['azaris'],resourcesPath:join(dir,'resources'),exit() {}}, __dirname:desktop,
    URL, URLSearchParams, AbortController, console:{log() {},error:(...args) => errors.push(args)}, clearTimeout, setTimeout:(fn,ms) => { timers.push({fn,ms}); return timers.length },
    require:id => id === 'electron' ? electron
      : id === './runtime.cjs' ? {...runtime,findRunning:async () => null,locate:async () => ({port:runtime.ports.live}),
        versionOf:async () => '1.2.3',entrance:async (_mode,port) => runtime.origin(port)+'/',signInCode:async () => 'c0de',
        computerMissing:async () => false,startMemory:async () => false,dockerAction:() => assert.fail('unexpected Docker request')}
      : id === join(desktop,'mac-access.cjs') ? access : id === join(desktop,'updater.cjs') ? updater
      : id === join(desktop,'package.json') ? stamp : require(id),
  })
  const page = place => windows.find(win => win.place === place && !win.gone)
  const cloudWindow = () => page('cloud')
  const from = (win = cloudWindow()) => ({sender:win?.webContents,senderFrame:win?.webContents.mainFrame})
  return {dir,windows,natives,quit,dialog:electron.dialog,handlers,ipcMain,from,badges,parents,asked,errors,calls,timers,app,updates,cloudWindow,
    host:() => host, local:() => local, exited:() => exited,
    picker:() => page('picker'),
    menu:label => menus.at(-1).find(item => item.label === label)?.submenu,
    keys() { const event = from(); ipcMain.emit(channels.groups,event); return event.returnValue && [...event.returnValue] },
    call:(name,...args) => handlers.get(name)?.(from(),...args),
    /** Opens the local workspace from the welcome screen's own handler. */
    async openLive() {
      if (!page('picker')) menus.at(-1).find(item => item.label === 'Cloud').submenu.find(item => item.label === 'Use Azaris on This Computer').click()
      await flush()
      assert.equal((await handlers.get('community:open')(from(page('picker')),'live')).error,undefined)
      return page('workspace')
    },
    async openCloud() { menus.at(-1).find(item => item.label === 'Cloud').submenu[0].click(); await flush() },
  }
}
const names = calls => calls.map(call => Array.isArray(call) ? call[0] : call)

test('it is wanted only on a Mac that already has it, or whose owner said yes',t => {
  const dir = mkdtempSync(join(tmpdir(),'mac-wanted-'))
  t.after(() => rmSync(dir,{recursive:true,force:true}))
  const on = (canHost = true,hosting = false) => macAccess.alreadyOn(dir,canHost,path => path === socket && hosting)
  const state = value => writeFileSync(join(dir,'state.json'),typeof value === 'string' ? value : JSON.stringify(value))
  assert.equal(on(),false)
  // The service is another copy's unless this folder has a state of its own.
  assert.equal(on(true,true),false)
  for (const value of ['{oops','[]','null','"paired"',{},{paired:null,settings:{terminal:true}},{paired:true}]) {
    state(value)
    assert.equal(on(),false,JSON.stringify(value))
  }
  state(pairedState)
  assert.equal(on(false),true)
  state({paired:null})
  assert.equal(on(true,true),true)
  assert.equal(on(false,true),false)
  rmSync(join(dir,'state.json'))
  for (const [text,wanted] of [['{"accepted":"yes"}',false],['{"accepted":false}',false],['',false],['{"accepted":true}',true]]) {
    writeFileSync(join(dir,macAccess.acceptedFile),text)
    assert.equal(on(),wanted)
  }
})

test('before the owner says yes the page gets updates, notifications, the way back and the offer only',async t => {
  const h = boot(t)
  await flush()
  assert.ok(h.picker())
  assert.equal(h.cloudWindow(),undefined)
  await h.openCloud()
  assert.deepEqual(h.keys(),['place','updates','notifications','offer'])
  assert.deepEqual([...h.handlers.keys()].filter(name => /^web-(mac|hosting|hermes)/.test(name)),[])
  assert.equal(h.menu('This Mac'),undefined)
  assert.deepEqual(await h.call(channels.offerGet),{available:true})
  assert.deepEqual(names(h.calls),['updates cloud','fetch '+prod+'/api/me'])
  assert.deepEqual(h.asked,[])
  assert.equal(existsSync(join(h.dir,macAccess.acceptedFile)),false)
})

test('the offer needs a sign-in the main process has confirmed itself',async t => {
  const h = boot(t,{me:null})
  await h.openCloud()
  assert.deepEqual(await h.call(channels.offerGet),{available:false,reason:'signed-out'})
  assert.deepEqual(await h.call(channels.offerAccept,{signedIn:true}),{ok:false,reason:'signed-out'})
  assert.deepEqual(h.asked,[])
  // Nor from any other page.
  h.cloudWindow().webContents.mainFrame.url = 'https://checkout.stripe.com/c/pay'
  assert.equal(await h.call(channels.offerAccept),null)
  assert.equal(h.keys(),null)
  assert.ok(!names(h.calls).includes('load'))
})

test('saying no changes nothing',async t => {
  const h = boot(t,{answers:[1]})
  await h.openCloud()
  assert.deepEqual(await h.call(channels.offerAccept),{ok:false,reason:'declined'})
  assert.equal(h.asked.length,1)
  assert.deepEqual([h.asked[0].defaultId,h.asked[0].cancelId,h.asked[0].buttons[1]],[1,1,'Cancel'])
  assert.match(h.asked[0].detail,/^Everything starts off/)
  assert.ok(!names(h.calls).includes('load'))
  assert.deepEqual(readdirSync(h.dir),['left-in-cloud'],'only where the app was left')
  assert.deepEqual(h.keys(),['place','updates','notifications','offer'])
})

test('saying yes starts it, then reloads Cloud with the full bridge',async t => {
  const h = boot(t)
  await h.openCloud()
  const answer = h.call(channels.offerAccept)
  assert.deepEqual(await h.call(channels.offerAccept),{ok:false,reason:'busy'},'one question at a time')
  assert.deepEqual(await answer,{ok:true})
  assert.deepEqual(h.keys(),['place','updates','notifications','mac','hermes','hosting'])
  assert.equal(await h.call('web-mac:get'),'settings')
  assert.equal(h.handlers.has(channels.offerAccept),false)
  assert.deepEqual(JSON.parse(readFileSync(join(h.dir,macAccess.acceptedFile))),{accepted:true})
  assert.ok(!h.calls.includes('reload'),'the answer reaches the page first')
  h.timers.find(timer => timer.ms === 250).fn()
  assert.ok(h.calls.includes('reload'))
  assert.deepEqual([...h.menu('This Mac')].map(item => item.label).filter(Boolean),
    ['Cloud agents: Connected','Pause Agents on This Mac','Recent Activity…','Settings for This Mac…'])
  for (const item of h.menu('This Mac').filter(item => item.click)) item.click()
  assert.deepEqual(h.calls.slice(-3),['pause true','activity','settings'])
  // Closing Cloud leaves the app running for the agents.
  h.natives[0].close()
  assert.ok(h.cloudWindow())
  assert.equal(h.cloudWindow().visible,false)
  h.quit()
  await flush()
  assert.ok(h.calls.includes('stop'))
})

test('an owner with earlier settings is told they are used again',async t => {
  const h = boot(t,{folder:{'state.json':{paired:null,lastAccount:{account_email:'owner@example.com'}}},answers:[1]})
  await h.openCloud()
  await h.call(channels.offerAccept)
  assert.match(h.asked[0].detail,/^Your earlier choices/)
})

test('when it can’t start the owner is asked to reopen the app, and it is tried again then',async t => {
  const h = boot(t,{module:{fails:true}})
  await h.openCloud()
  assert.deepEqual(await h.call(channels.offerAccept),{ok:false,reason:'failed'})
  assert.ok(h.calls.includes('stop'))
  assert.deepEqual(await h.call(channels.offerGet),{available:false,reason:'restart'})
  assert.deepEqual(await h.call(channels.offerAccept),{ok:false,reason:'restart'})
  assert.equal(h.menu('This Mac'),undefined)
  assert.equal(macAccess.alreadyOn(h.dir,false),true)
})

test('an upgraded owner lands in Cloud with everything working, and no question',async t => {
  const h = boot(t,{folder:{'state.json':pairedState}})
  await flush()
  assert.deepEqual(h.cloudWindow().loads,[prod+'/app'])
  assert.equal(h.cloudWindow().visible,true)
  assert.equal(h.picker(),undefined)
  assert.deepEqual(h.keys(),['place','updates','notifications','mac','hermes','hosting'])
  assert.deepEqual(h.asked,[])
  assert.deepEqual(h.calls.slice(0,2),['load',['watch',{reports:true,version:'1.2.3',environment:'prod'}]])
  assert.deepEqual(names(h.calls).filter(call => ['hand off','start','updates cloud'].includes(call)).slice(0,3),['hand off','start','updates cloud'])
  const {identity,...rest} = h.host()
  assert.deepEqual({canHost:rest.canHost,folder:rest.folder,target:rest.target,version:rest.version,packaged:rest.packaged,helperPath:rest.helperPath},
    {canHost:true,folder:h.dir,target:'production',version:'1.2.3',packaged:true,helperPath:join(h.dir,'resources/azaris-helper')})
  assert.equal(identity.nativeHost,'ai.azaris.desktop')
  // The welcome screen is one menu away, and never in the way.
  h.app.emit('second-instance',{},['azaris'])
  assert.equal(h.picker(),undefined)
  h.app.emit('activate')
  assert.ok(h.calls.includes('activated'))
})

test('a silent update comes back out of sight, and the Dock brings Cloud up',async t => {
  const h = boot(t,{folder:{'state.json':pairedState},module:{quiet:true}})
  await flush()
  assert.equal(h.windows.length,0)
  assert.equal(h.calls.find(call => call[0] === 'start')[1].hidden,true)
  h.app.emit('activate')
  await flush()
  assert.equal(h.cloudWindow().visible,true)
})

test('a second copy hands over to the one the login item keeps open',async t => {
  const h = boot(t,{folder:{'state.json':pairedState},module:{handOff:true}})
  await flush()
  assert.equal(h.exited(),0)
  assert.equal(h.windows.length,0)
  assert.ok(!names(h.calls).includes('start'))
})

test('a paired Mac whose access fails to start still opens Cloud',async t => {
  const h = boot(t,{folder:{'state.json':pairedState,'Partitions/azaris-web':null},module:{fails:true}})
  await flush()
  assert.ok(h.cloudWindow())
  assert.ok(h.errors.some(([title]) => title === 'Your agents can’t use this Mac right now'))
  assert.deepEqual(h.keys(),['place','updates','notifications'])
})

test('an earlier Cloud session opens Cloud first, unless they work locally or it isn’t this app’s',async t => {
  const session = {'Partitions/azaris-web':null}
  assert.equal(boot(t,{folder:session}).windows[0].place,'cloud')
  for (const options of [{},{folder:{...session,'Partitions/community-live':null}},{official:false,folder:session}]) {
    assert.equal(boot(t,options).windows[0].place,'picker')
  }
})

test('an owner who starts in Cloud keeps it open behind a closed window, without Mac access',async t => {
  const h = boot(t,{folder:{'Partitions/azaris-web':null}})
  await flush()
  const win = h.cloudWindow()
  h.natives[0].close()
  assert.equal(h.cloudWindow(),win)
  assert.equal(win.visible,false)
  assert.equal(h.picker(),undefined)
  assert.deepEqual(h.keys(),['place','updates','notifications','offer'])
  // Nobody would see a question that hangs from a hidden window.
  await h.call(channels.offerAccept)
  assert.deepEqual(h.parents,[null])
  h.app.emit('activate')
  assert.equal(win.visible,true)
  // An update restart and a quit really close it.
  assert.equal(await h.updates[0].closeWorkspaces({quiet:true}),true)
  assert.equal(h.cloudWindow(),undefined)
})

test('someone who opened Cloud from the welcome screen goes back to it',async t => {
  const h = boot(t)
  await h.openCloud()
  // Their Cloud session exists from now on. The next launch starts there, this one doesn't.
  mkdirSync(join(h.dir,'Partitions/azaris-web'),{recursive:true})
  const win = h.cloudWindow()
  assert.equal(h.picker().visible,false)
  await win.webContents.loadURL(prod+'/login')
  h.natives[0].close()
  assert.equal(h.natives[0].visible,false)
  h.app.emit('activate')
  assert.deepEqual([h.picker().visible,win.visible],[true,false])
})

test('only having seen Cloud’s sign-in page doesn’t make the next launch open there',async t => {
  const session = {'Partitions/azaris-web':null}
  const h = boot(t)
  await h.openCloud()
  await h.cloudWindow().webContents.loadURL(prod+'/login')
  h.quit()
  await flush()
  const kept = readFileSync(join(h.dir,'left-in-cloud'),'utf8')
  assert.equal(boot(t,{folder:{...session,'left-in-cloud':kept}}).windows[0].place,'picker')
  // Whoever has only ever used Cloud and was signed out there still starts there.
  const owner = boot(t,{folder:session})
  await flush()
  await owner.cloudWindow().webContents.loadURL(prod+'/login')
  owner.quit()
  await flush()
  assert.equal(existsSync(join(owner.dir,'left-in-cloud')),false)
})

test('someone who started in Cloud and then cleared it or chose this computer starts there next time',async t => {
  const session = {'Partitions/azaris-web':null}
  const again = h => boot(t,{folder:{...session,'left-in-cloud':readFileSync(join(h.dir,'left-in-cloud'),'utf8')}}).windows[0].place
  const cleared = boot(t,{folder:session,answers:[1]})
  await flush()
  cleared.menu('Cloud').at(-1).click()
  await flush()
  assert.equal(cleared.picker().visible,true)
  assert.equal(again(cleared),'picker')
  const chose = boot(t,{folder:session})
  await flush()
  chose.menu('Cloud').find(item => item.label === 'Use Azaris on This Computer').click()
  await flush()
  assert.equal(chose.picker().visible,true)
  assert.equal(again(chose),'picker')
})

test('a quiet restart called off by the page behind says the owner is still in Cloud',async t => {
  const h = boot(t,{folder:{'state.json':pairedState}})
  await flush()
  const live = await h.openLive()
  await h.openCloud()
  live.dirty = true
  assert.equal(await h.updates[0].closeWorkspaces({quiet:true}),false)
  assert.equal(live.front,true,'the page with the work is there')
  assert.equal(readFileSync(join(h.dir,'left-in-cloud'),'utf8'),'')
  // Minimized doesn't count as showing, or the app would pop up after updating.
  h.natives[0].minimized = true
  assert.equal(h.host().windowVisible(),false)
})

test('nothing opens again while a restart to update is on its way, and a quit still quits',async t => {
  const h = boot(t,{folder:{'state.json':pairedState}})
  await flush()
  assert.equal(await h.updates[0].closeWorkspaces({quiet:true}),true)
  h.menu('Window').find(item => item.label === 'Azaris').click()
  h.app.emit('activate')
  h.menu('Azaris').find(item => item.label === 'Settings…').click()
  await flush()
  assert.deepEqual([h.natives.length,h.natives[0].isDestroyed()],[1,true])
  // One that failed opens the app as before.
  h.updates[0].afterInstallFailed()
  await flush()
  assert.equal(h.cloudWindow().visible,true)
})

test('quitting while a quiet restart waits for a page is not forgotten',async t => {
  const h = boot(t,{folder:{'state.json':pairedState}})
  await flush()
  const cloud = h.cloudWindow(), close = cloud.webContents.close
  cloud.webContents.close = options => { if (!options) close() } // It hangs.
  const waits = []
  t.mock.method(global,'setTimeout',(fn,ms) => waits.push({fn,ms}))
  const restart = h.updates[0].closeWorkspaces({quiet:true})
  h.quit()
  assert.equal(cloud.isDestroyed(),false)
  assert.deepEqual(waits.map(wait => wait.ms),[30_000,5000])
  waits[1].fn()
  assert.equal(await restart,true)
  assert.equal(cloud.isDestroyed(),true)
})

test('signed in to Cloud, closing the window hides it and the next launch opens there, until the owner goes back or signs out',async t => {
  const marked = h => existsSync(join(h.dir,'left-in-cloud')) && readFileSync(join(h.dir,'left-in-cloud'),'utf8') !== 'no'
  const h = boot(t)
  await h.openCloud()
  const win = h.cloudWindow()
  h.natives[0].close()
  assert.deepEqual([win.gone,win.visible,h.picker().visible],[undefined,false,false])
  h.app.emit('activate')
  assert.equal(win.visible,true)
  // Work in the page behind is asked about, which doesn't change where they were.
  const live = await h.openLive()
  live.dirty = true
  await h.openCloud()
  h.dialog.showMessageBoxSync = () => 1
  h.quit()
  await flush()
  assert.deepEqual([win.gone,live.gone],[true,true])
  assert.equal(marked(h),true)
  const next = boot(t,{folder:{'left-in-cloud':''}})
  await flush()
  assert.deepEqual(next.cloudWindow().loads,[prod+'/app'])
  assert.equal(next.picker(),undefined)
  // Offline says nothing about where the owner works.
  await next.cloudWindow().webContents.loadURL('data:text/html,offline')
  assert.equal(marked(next),true)
  await next.openLive()
  assert.equal(marked(next),false)
  await next.openCloud()
  await next.cloudWindow().webContents.loadURL(prod+'/app')
  assert.equal(marked(next),true)
  await next.cloudWindow().webContents.loadURL(prod+'/login')
  assert.equal(marked(next),false)
  // So does clearing the sign-in on this computer.
  const cleared = boot(t,{folder:{'left-in-cloud':''},answers:[1]})
  await flush()
  cleared.menu('Cloud').at(-1).click()
  await flush()
  assert.deepEqual([cleared.cloudWindow(),marked(cleared)],[undefined,false])
})

test('a link that opens the app after connecting one lands on its page, and only that kind',async t => {
  const done = 'azaris-desktop://integrations/done?status=connected&provider=gmail'
  const page = prod+'/app/integrations?status=connected&provider=gmail'
  const cloud = {'Partitions/azaris-web':null}
  for (const options of [{folder:cloud},{folder:{'state.json':pairedState}},{folder:{'state.json':pairedState},module:{quiet:true}}]) {
    const h = boot(t,{...options,links:[done]})
    await flush()
    assert.deepEqual(h.cloudWindow().loads,[page])
  }
  // Hidden after an update, with no Cloud window yet.
  const hidden = boot(t,{folder:{'state.json':pairedState},module:{quiet:true}})
  await flush()
  hidden.app.emit('open-url',{preventDefault() {}},'azaris-desktop://signin?s=old')
  assert.equal(hidden.windows.length,0)
  hidden.app.emit('open-url',{preventDefault() {}},done)
  await flush()
  assert.deepEqual(hidden.cloudWindow().loads,[page])
  for (const link of ['azaris-desktop://signin?s=old&type=magiclink&token_hash=abcdefgh&email=a@b.co','azaris-desktop://integrations/other','azaris-community://integrations/done']) {
    const h = boot(t,{folder:cloud,links:[link]})
    await flush()
    assert.deepEqual(h.cloudWindow().loads,[prod+'/app'],link)
  }
  // Someone who works locally is never taken online by a link.
  const local = boot(t,{links:[done]})
  await flush()
  local.app.emit('open-url',{preventDefault() {}},done)
  await flush()
  assert.equal(local.cloudWindow(),undefined)
  assert.deepEqual(names(local.calls),[])
})

test('moving to Applications is offered only to someone who starts in Cloud',async t => {
  for (const [folder,offered] of [[{'Partitions/azaris-web':null},true],[{'state.json':pairedState},true],[{},false]]) {
    const h = boot(t,{folder})
    await flush()
    assert.equal(names(h.calls).includes('offer move'),offered)
  }
})

test('the settings shortcut is there with Mac access on, even with no Cloud window',async t => {
  const settings = h => h.menu('Cloud').some(item => item.label === 'Cloud settings…')
  const h = boot(t,{folder:{'state.json':pairedState},module:{quiet:true}})
  await flush()
  assert.equal(h.cloudWindow(),undefined)
  assert.equal(settings(h),true)
  assert.equal(settings(boot(t)),false)
})

test('only the official Apple silicon build can host, and other builds keep everything else',async t => {
  for (const [options,hosting] of [[{},true],[{arch:'x64'},false],[{official:false},false]]) {
    const h = boot(t,{...options,hosted:true,folder:{'state.json':pairedState}})
    await flush()
    assert.equal(h.host().canHost,hosting)
    assert.equal(h.keys().includes('hosting'),hosting)
    assert.ok(h.keys().includes('mac') && h.keys().includes('hermes'))
    assert.equal(names(h.calls).includes('hand off'),hosting)
    assert.equal(h.calls.find(call => call[0] === 'watch')[1].reports,options.official !== false)
  }
})

test('the switch in Cloud’s sidebar shows this computer, and Cloud stays as it was',async t => {
  const h = boot(t)
  await flush()
  const live = await h.openLive()
  await h.openCloud()
  const cloud = h.cloudWindow(), loads = cloud.loads.length
  const front = () => h.natives[0].children.filter(view => view.shown).at(-1)
  assert.equal(front(),cloud)
  // Not from a page Cloud only passes through.
  const {url} = cloud.webContents.mainFrame
  cloud.webContents.mainFrame.url = 'https://checkout.stripe.com/c/pay'
  assert.equal(await h.call(channels.placeComputer),null)
  assert.equal(front(),cloud)
  cloud.webContents.mainFrame.url = url
  await h.call(channels.placeComputer,'live')
  await flush()
  assert.equal(front(),live)
  assert.equal(cloud.loads.length,loads)
  assert.equal(cloud.isDestroyed(),false)
})

test('Windows, Linux and a build without the Mac code get the way back and nothing else',async t => {
  for (const options of [{platform:'win32',arch:'x64'},{platform:'linux',arch:'x64'},{built:false}]) {
    const h = boot(t,{...options,folder:{'state.json':pairedState,[macAccess.acceptedFile]:{accepted:true}}})
    await h.openCloud()
    assert.equal(h.cloudWindow().options.webPreferences.preload,join(desktop,'cloud-preload.cjs'))
    assert.deepEqual([...h.handlers.keys()].filter(name => name.startsWith('web-')),[channels.placeComputer])
    assert.deepEqual(h.keys(),['place'])
    assert.ok(!names(h.calls).includes('load'))
  }
})

test('the page may ask for an update restart, which closes Cloud too',async t => {
  const h = boot(t,{update:{kind:'ready',version:'2.0.0',path:'/private'}})
  await h.openCloud()
  assert.deepEqual(await h.call(channels.updateGet),{kind:'ready',version:'2.0.0'})
  assert.equal(await h.call(channels.updateInstall,{quiet:true}),true)
  assert.deepEqual(h.calls.at(-1),['install',undefined])
  h.updates[0].onChange({kind:'downloading',version:'2.0.0',percent:4,secret:1})
  assert.deepEqual(h.cloudWindow().webContents.sent.at(-1),[channels.updateChanged,{kind:'downloading',version:'2.0.0',percent:4}])
  assert.equal(await h.updates[0].closeWorkspaces({quiet:true}),true)
  assert.equal(h.cloudWindow(),undefined)
})

test('a local workspace never reaches Cloud’s Mac access, and Cloud never reaches the workspace',async t => {
  const h = boot(t,{folder:{'state.json':pairedState}})
  await flush()
  const live = await h.openLive(), cloud = h.cloudWindow()
  assert.equal(live.options.webPreferences.preload,join(desktop,'workspace-preload.cjs'))
  assert.deepEqual([...live.options.webPreferences.additionalArguments],['--azaris-workspace='+runtime.origin(runtime.ports.live),'--azaris-mac'])
  const remote = [...h.handlers.keys()].filter(name => name.startsWith('web-'))
  for (const name of ['web-mac:get','web-hermes:find','web-hosting:get',channels.updateInstall]) assert.ok(remote.includes(name),name)
  const own = live.webContents.mainFrame.url, before = h.calls.length
  // Neither as itself, nor claiming Cloud's address, nor with Cloud's frame.
  for (const [url,frame] of [[own],[prod+'/app'],[own,cloud.webContents.mainFrame]]) {
    live.webContents.mainFrame.url = url
    const event = {sender:live.webContents,senderFrame:frame ?? live.webContents.mainFrame}
    for (const name of remote) assert.equal(await h.handlers.get(name)(event),null,name)
    h.ipcMain.emit(channels.groups,event)
    assert.equal(event.returnValue,null)
  }
  live.webContents.mainFrame.url = own
  assert.equal(h.calls.length,before,'nothing ran')
  h.host().cloud.send('web-mac:changed','settings')
  h.updates[0].onChange({kind:'ready',version:'2.0.0'})
  assert.deepEqual(live.webContents.sent.map(([channel]) => channel),['workspace:update-changed'])
  assert.deepEqual(cloud.webContents.sent.map(([channel]) => channel),['web-mac:changed',channels.updateChanged])
  // The other way round.
  const local = [...h.handlers.keys()].filter(name => name.startsWith('workspace:'))
  assert.equal(local.length,9)
  for (const name of local) assert.throws(() => h.handlers.get(name)(h.from()),/Invalid/)
})

const localAccepted = dir => JSON.parse(readFileSync(join(dir,'local-agents/mac-access.json'),'utf8'))
const ask = (h,win,...args) => h.handlers.get('workspace:mac')(h.from(win),...args)
const plain = value => JSON.parse(JSON.stringify(value))

test('agents on this computer get this Mac only after a yes of their own, which gives Cloud nothing',async t => {
  const h = boot(t,{answers:[1,0]})
  await flush()
  const live = await h.openLive()
  assert.deepEqual(plain(await ask(h,live,'get')),{off:true})
  assert.deepEqual(plain(await ask(h,live,'update',{terminal:true})),{off:true},'nothing to change yet')
  assert.deepEqual([h.asked,h.calls.filter(call => call === 'load')],[[],[]])
  assert.deepEqual(plain(await ask(h,live,'turnOn')),{off:true})
  assert.match(h.asked[0].message,/agents on this computer/)
  assert.equal(h.asked[0].defaultId,1)
  assert.equal(existsSync(join(h.dir,'local-agents')),false,'no is remembered by nothing')
  assert.ok(!h.calls.includes('load'))
  assert.equal((await ask(h,live,'turnOn')).status,'Connected')
  assert.deepEqual(localAccepted(h.dir),{accepted:true})
  assert.deepEqual(h.calls.filter(call => /^(local|load)/.test(call) && typeof call === 'string'),['load','local start'])
  assert.equal(h.local().folder,join(h.dir,'local-agents'))
  assert.equal(h.local().appFolder,h.dir,'Chrome’s extension has one place to connect')
  assert.match(h.asked.at(-1)?.detail ?? '',/Chrome extension/)
  // Cloud's side is as off as before.
  assert.equal(h.host(),undefined)
  assert.equal(existsSync(join(h.dir,'mac-access.json')),false)
  assert.ok(![...h.handlers.keys()].some(name => name.startsWith('web-mac')))
  // It connects with a code from Docker, to the address the app itself found.
  assert.deepEqual(plain(await h.local().workspace()),{origin:runtime.origin(runtime.ports.live),code:'c0de'})
  h.local().changed({status:'Connected'})
  assert.deepEqual(live.webContents.sent.at(-1),['workspace:mac-changed',{status:'Connected'}])
  assert.deepEqual(plain(h.menu('This Mac').map(item => item.label ?? '-')),['Agents on this computer: Connected','Pause Agents on This Computer','What They Can Use…'])
  h.menu('This Mac')[1].click()
  assert.equal(h.calls.at(-1),'local pause true')
  h.menu('This Mac')[2].click()
  assert.equal(live.loads.at(-1),runtime.origin(runtime.ports.live)+'/app/settings#computer')
  h.quit()
  await flush()
  assert.ok(h.calls.includes('local stop'))
})

test('the workspace’s page reaches this Mac’s controls by name, and nobody else does',async t => {
  const h = boot(t)
  await flush()
  const live = await h.openLive()
  await ask(h,live,'turnOn')
  await ask(h,live,'setAutoSend','a1','Atlas',true,'extra')
  assert.deepEqual(plain(h.calls.at(-1)),['local set-auto-send','a1','Atlas',true])
  const before = h.calls.length
  for (const name of ['connect','web-mac:get','constructor','start',undefined,{}]) assert.equal(await ask(h,live,name),null)
  await h.openCloud()
  assert.throws(() => ask(h,h.cloudWindow(),'get'),/Invalid/)
  const own = live.webContents.mainFrame.url
  live.webContents.mainFrame.url = 'https://example.org/'
  assert.throws(() => ask(h,live,'get'),/Invalid/)
  live.webContents.mainFrame.url = own
  assert.ok(h.calls.slice(before).every(call => !Array.isArray(call)))
})

test('a page gets nothing while the app isn’t connected to the workspace it came from',async t => {
  const module = {}, connecting = {off:true,reason:'connecting'}
  const h = boot(t,{module})
  await flush()
  const live = await h.openLive()
  await ask(h,live,'turnOn')
  const before = h.calls.length
  for (const at of [null,'http://127.0.0.1:1']) {
    module.localAt = at
    assert.deepEqual(plain(await ask(h,live,'get')),connecting)
    assert.deepEqual(plain(await ask(h,live,'update',{terminal:true})),connecting)
    h.local().changed({status:'Offline'})
    assert.deepEqual(plain(live.webContents.sent.at(-1)),['workspace:mac-changed',connecting])
  }
  assert.ok(h.calls.slice(before).every(call => !Array.isArray(call)))
})

test('after a yes it starts with the app, and a failure says to reopen it',async t => {
  const folder = {'local-agents':null}
  const later = dir => writeFileSync(join(dir,'local-agents/mac-access.json'),'{"accepted":true}')
  const h = boot(t,{folder,before:later})
  await flush()
  assert.ok(h.calls.includes('local start'))
  assert.equal(h.host(),undefined)
  const failing = boot(t,{folder,before:later,module:{localFails:true}})
  await flush()
  const live = await failing.openLive()
  assert.deepEqual(plain(await ask(failing,live,'get')),{off:true,reason:'restart'})
  await ask(failing,live,'turnOn')
  assert.deepEqual(failing.asked,[])
  // A Mac that can't run it, or another system, has no such thing.
  for (const options of [{built:false},{platform:'linux'}]) {
    const none = boot(t,{folder,before:later,...options})
    await flush()
    const page = await none.openLive()
    assert.deepEqual([...page.options.webPreferences.additionalArguments],['--azaris-workspace='+runtime.origin(runtime.ports.live)])
    assert.equal(await ask(none,page,'turnOn'),null)
    assert.ok(!none.calls.includes('load'))
  }
})

test('a quiet update waits for what an agent on this computer is doing',async t => {
  const module = {busy:true}
  const h = boot(t,{folder:{'state.json':pairedState,'local-agents':null},before:dir => writeFileSync(join(dir,'local-agents/mac-access.json'),'{"accepted":true}'),module})
  await flush()
  assert.equal(await h.host().updates.installQuietly(),false)
  module.busy = false
  assert.equal(await h.host().updates.installQuietly(),true)
  assert.deepEqual(plain(h.menu('This Mac').map(item => item.label ?? '-')),['Cloud agents: Connected','-','Pause Agents on This Mac','Recent Activity…','Settings for This Mac…','-','Agents on this computer: Connected','Pause Agents on This Computer','What They Can Use…'])
})

test('Cloud and a local workspace share the Dock count, the Dock click and the settings shortcut',async t => {
  const h = boot(t,{folder:{'state.json':pairedState}})
  await flush()
  const live = await h.openLive(), cloud = h.cloudWindow()
  await h.call(channels.notifyBadge,3)
  h.handlers.get('workspace:badge')(h.from(live),2)
  await h.call(channels.notifyBadge,0)
  assert.deepEqual(h.badges.slice(-3),[3,5,2])
  assert.deepEqual([live.visible,cloud.visible],[true,false],'one at a time')
  // Closing the window only hides it. The Dock brings back the page that was in front.
  const [native] = h.natives
  native.close()
  assert.deepEqual([native.visible,live.isDestroyed(),cloud.isDestroyed()],[false,false,false])
  assert.equal(h.host().windowVisible(),false)
  h.app.emit('activate')
  assert.deepEqual([live.visible,cloud.visible],[true,false])
  assert.equal(h.host().windowVisible(),true)
  // What moves out of the way when an agent uses the screen, whatever is in front.
  assert.equal(h.host().cloud.window(),native)
  native.close()
  // A quiet update keeps a page with unsaved work, and shows nobody anything.
  live.dirty = true
  assert.equal(await h.updates[0].closeWorkspaces({quiet:true}),false)
  assert.deepEqual([native.visible,live.isDestroyed(),cloud.isDestroyed()],[false,false,false])
  assert.deepEqual(h.asked,[])
  live.dirty = false
  assert.equal(await h.updates[0].closeWorkspaces({quiet:true}),true)
  assert.deepEqual([live.isDestroyed(),cloud.isDestroyed()],[true,true])
})

test('the settings shortcut opens Cloud’s settings for someone who only uses Cloud',async t => {
  const h = boot(t,{folder:{'state.json':pairedState},module:{quiet:true}})
  await flush()
  h.menu('Azaris').find(item => item.label === 'Settings…').click()
  await flush()
  assert.deepEqual(h.cloudWindow().loads,[prod+'/app/settings#computer'])
  assert.equal(h.picker(),undefined)
})

test('nothing else in the app names the Mac module',() => {
  for (const file of readdirSync(desktop).filter(name => name.endsWith('.cjs') && !['mac-access.cjs','packaging.cjs','verify-package.cjs','package-signed.cjs'].includes(name))) {
    assert.doesNotMatch(readFileSync(join(desktop,file),'utf8'),/dist\/mac|azaris-helper|azarisd/,file)
  }
})
