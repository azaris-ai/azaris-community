// Offline update tests: electron-updater, Electron, dialogs, timers and the
// filesystem are all fakes. No network, download or install happens.
const {test} = require('node:test')
const assert = require('node:assert/strict')
const {EventEmitter} = require('node:events')
const {readFileSync} = require('node:fs')
const {join} = require('node:path')
const {runInNewContext} = require('node:vm')
const updaterModule = require('../updater.cjs')
const runtime = require('../runtime.cjs')
const macAccess = require('../mac-access.cjs')
const {fakeWindows} = require('./fake-window.cjs')
const {createUpdater, eligibility, FEED, NIGHTLY_FEED, FIRST_CHECK_MS, EVERY_MS, STALE_MS, NIGHTLY_EVERY_MS, NIGHTLY_STALE_MS} = updaterModule

const desktop = join(__dirname,'..')
const RES = '/Applications/Azaris Desktop.app/Contents/Resources'
const USER = '/fixture/profile'
const yml = () => 'provider: generic\nurl: '+FEED+'\nupdaterCacheDirName: azaris-desktop-updater\n'
const tick = () => new Promise(resolve => setImmediate(resolve))

function fakeAutoUpdater({result = {}} = {}) {
  const u = Object.assign(new EventEmitter(),{
    feeds:[], checks:0, installs:[],
    setFeedURL(options) { this.feeds.push(options) },
    async checkForUpdates() { this.checks++; if (result instanceof Error) throw result; return result },
    quitAndInstall(...args) { this.installs.push(args) },
  })
  return u
}

function fakeTimers() {
  const pending = []
  return {
    pending,
    setTimeout:(fn,ms) => { const t = {fn,ms,kind:'timeout'}; pending.push(t); return t },
    setInterval:(fn,ms) => { const t = {fn,ms,kind:'interval'}; pending.push(t); return t },
    clearTimeout:t => { t.cleared = true },
    clearInterval:t => { t.cleared = true },
    fire(kind) { for (const t of pending) if (t.kind === kind && !t.cleared) t.fn() },
    live() { return pending.filter(t => !t.cleared) },
  }
}

function fakeDialog(responses = []) {
  const shown = []
  return {shown, showMessageBox:async (...args) => {
    shown.push(args.at(-1))
    const answer = responses.shift() ?? 1
    return typeof answer === 'object' ? answer : {response:answer}
  }}
}

function setup(overrides = {}) {
  const files = new Map([[join(RES,'app-update.yml'),yml()], ...(overrides.files ?? [])])
  const written = []
  const autoUpdater = overrides.autoUpdater ?? fakeAutoUpdater()
  const timers = fakeTimers()
  const dialog = fakeDialog(overrides.responses)
  let loads = 0, online = overrides.online ?? true
  const closes = []
  const changes = [], ready = []
  const app = {isPackaged:true, getVersion:() => '1.2.3', isInApplicationsFolder:() => true, ...overrides.app}
  const updater = createUpdater({
    app, dialog, platform:'darwin', arch:'arm64', resourcesPath:RES, userDataDir:USER,
    readText:path => { if (!files.has(path)) throw Error('ENOENT'); return files.get(path) },
    writeText:(path,text) => { written.push([path,text]); files.set(path,text) },
    loadUpdater:() => { loads++; if (overrides.loadError) throw overrides.loadError; return autoUpdater },
    loadPackage:() => ({azarisOfficialRelease:true}),
    timers, log:() => {},
    hasOnlineWorkspace:() => online,
    closeWorkspaces:async () => { closes.push(true); return overrides.closeResult ?? true },
    onChange:state => changes.push(state.kind),
    onReady:version => ready.push(version),
    ...overrides.deps,
  })
  return {updater, autoUpdater, timers, dialog, files, written, closes, changes, ready,
    loads:() => loads, setOnline:v => { online = v }}
}

test('eligibility requires every part of the official Mac release contract', () => {
  const good = {isPackaged:true, version:'1.2.3', platform:'darwin', arch:'arm64',
    pkg:{azarisOfficialRelease:true}, feedConfigText:yml()}
  // One feed for both, because it names a ZIP for each.
  for (const arch of ['arm64','x64']) assert.deepEqual(eligibility({...good, arch}),{ok:true, feed:'https://azaris-downloads.t3.tigrisfiles.io/desktop/updates'})
  const cases = [
    [{isPackaged:false},'development'], [{isPackaged:undefined},'development'],
    [{platform:'win32'},'platform'], [{platform:'linux'},'platform'],
    [{arch:'ia32'},'arch'], [{arch:'arm'},'arch'],
    [{version:'1.2.3-beta.1'},'version'], [{version:'1.2'},'version'], [{version:'v1.2.3'},'version'],
    [{pkg:{}},'unofficial'], [{pkg:{azarisOfficialRelease:'true'}},'unofficial'], [{pkg:undefined},'unofficial'],
    [{feedConfigText:undefined},'feed-missing'],
    [{feedConfigText:'provider: generic\nurl: https://azaris-downloads.t3.tigrisfiles.io/desktop/updates/mac-arm64\n'},'feed-mismatch'],
    [{feedConfigText:'provider: generic\nurl: https://azaris-downloads.t3.tigrisfiles.io.example.org/desktop/updates\n'},'feed-mismatch'],
    [{feedConfigText:'provider: github\nowner: azaris\n'},'feed-mismatch'],
    [{feedConfigText:yml().replace('generic','s3')},'feed-mismatch'],
  ]
  for (const [change,reason] of cases) assert.deepEqual(eligibility({...good,...change}),{ok:false, reason},JSON.stringify(change))
  assert.equal(eligibility({...good, feedConfigText:yml().replace('/updates','/updates/')}).ok,true)
})

test('eligibility stops at the first failing check without reading the rest', () => {
  const touched = []
  const input = {isPackaged:false, platform:'darwin', arch:'arm64',
    get version() { touched.push('version'); throw Error('not ready') },
    get pkg() { touched.push('pkg') }, get feedConfigText() { touched.push('feed') }}
  assert.equal(eligibility(input).reason,'development')
  assert.deepEqual(touched,[])
})

test('ineligible builds never load electron-updater, schedule checks or write preferences', async () => {
  const variants = [
    {app:{isPackaged:false}},
    {app:{getVersion:() => '1.2.3-rc.1'}},
    {deps:{platform:'win32'}}, {deps:{platform:'linux'}}, {deps:{arch:'ia32'}},
    {deps:{loadPackage:() => ({})}},
    {deps:{loadPackage:() => { throw Error('missing') }}},
    {files:[[join(RES,'app-update.yml'),'provider: generic\nurl: https://azaris-downloads.t3.tigrisfiles.io/community/updates\n']]},
    {deps:{resourcesPath:undefined}},
  ]
  for (const variant of variants) {
    const s = setup(variant)
    assert.equal(s.updater.enabled,false)
    s.updater.workspaceOpened('local')
    s.updater.setAutomatic(true)
    await s.updater.check()
    await s.updater.check({manual:true})
    assert.equal(s.loads(),0)
    assert.equal(s.autoUpdater.checks,0)
    assert.deepEqual(s.timers.pending,[])
    assert.deepEqual(s.written,[])
    assert.equal(s.dialog.shown.length,1,'manual check explains why')
    assert.equal(s.dialog.shown[0].message,'Updates are not available')
  }
  // Windows and Linux have no update menu at all.
  assert.deepEqual(setup({deps:{platform:'win32'}}).updater.menuItems(),[])
  // A Mac development build shows only the manual item, which explains itself.
  const dev = setup({app:{isPackaged:false}}).updater.menuItems()
  assert.deepEqual(dev.map(i => i.label),['Check for Updates…'])
})

test('a missing feed file keeps updates off', () => {
  const s = setup({deps:{readText:() => { throw Error('ENOENT') }}})
  assert.equal(s.updater.enabled,false)
  assert.equal(s.updater.reason,'feed-missing')
})

test('Replay alone stays offline; Local, Live or Cloud starts automatic checks', async () => {
  const s = setup()
  assert.equal(s.updater.enabled,true)
  s.updater.workspaceOpened('replay')
  assert.deepEqual(s.timers.pending,[])
  assert.equal(s.loads(),0)
  s.updater.workspaceOpened('local')
  s.updater.workspaceOpened('live')
  assert.deepEqual(s.timers.live().map(t => [t.kind,t.ms]),[['timeout',FIRST_CHECK_MS],['interval',EVERY_MS]])
  assert.equal(s.loads(),0,'nothing loads until the first check runs')
  s.timers.fire('timeout')
  await tick()
  assert.equal(s.autoUpdater.checks,1)
  assert.deepEqual(s.autoUpdater.feeds,[{provider:'generic', url:FEED, channel:'latest'}])
  assert.equal(s.autoUpdater.autoDownload,true)
  assert.equal(s.autoUpdater.allowDowngrade,false)
  assert.equal(s.autoUpdater.allowPrerelease,false)
  // When only Replay is left open, scheduled checks skip.
  s.setOnline(false)
  s.timers.fire('interval')
  await tick()
  assert.equal(s.autoUpdater.checks,1)
  s.setOnline(true)
  s.timers.fire('interval')
  await tick()
  assert.equal(s.autoUpdater.checks,2)
  assert.deepEqual(s.dialog.shown,[],'automatic checks are quiet')
})

test('an Intel Mac uses the same feed', async () => {
  const s = setup({arch:'x64', deps:{arch:'x64'}})
  await s.updater.check({manual:true})
  assert.deepEqual(s.autoUpdater.feeds,[{provider:'generic', url:FEED, channel:'latest'}])
})

test('opting out stops automatic checks, persists, and keeps the manual check', async () => {
  const s = setup()
  s.updater.workspaceOpened('local')
  const [auto] = s.updater.menuItems().filter(i => i.type === 'checkbox')
  assert.equal(auto.checked,true)
  auto.click({checked:false})
  assert.equal(s.updater.automatic(),false)
  assert.deepEqual(s.written,[[join(USER,'updates.json'),'{"automatic":false}\n']])
  assert.deepEqual(s.timers.live(),[])
  s.timers.fire('timeout'); s.timers.fire('interval')
  s.updater.workspaceOpened('live')
  assert.deepEqual(s.timers.live(),[])
  assert.equal(s.autoUpdater.checks,0)
  await s.updater.check({manual:true})
  assert.equal(s.autoUpdater.checks,1)

  // The choice survives a restart.
  const again = setup({files:[[join(USER,'updates.json'),'{"automatic":false}\n']]})
  again.updater.workspaceOpened('local')
  assert.equal(again.updater.automatic(),false)
  assert.deepEqual(again.timers.pending,[])
  // Turning it back on with a workspace open starts checks right away.
  again.updater.setAutomatic(true)
  assert.equal(again.timers.live().length,2)
  // A corrupt preference file means the default (on).
  assert.equal(setup({files:[[join(USER,'updates.json'),'{oops']]}).updater.automatic(),true)
})

test('nightly updates are asked for, use their own feed and check more often', async () => {
  const item = s => s.updater.menuItems().find(i => i.label === 'Get Nightly Updates')
  const s = setup({responses:[1,0]})
  s.updater.workspaceOpened('local')
  await s.updater.check()
  assert.equal(item(s).checked,false)
  item(s).click({checked:true})
  await tick()
  assert.equal(s.updater.nightly(),false,'canceled')
  assert.deepEqual(s.written,[])
  assert.equal(s.changes.length,1,'the menu is drawn again without the tick')

  item(s).click({checked:true})
  await tick()
  assert.equal(item(s).checked,true)
  assert.deepEqual(s.written,[[join(USER,'updates.json'),'{"automatic":true,"nightly":true}\n']])
  assert.deepEqual(s.autoUpdater.feeds.map(f => f.url),[FEED,NIGHTLY_FEED])
  assert.equal(s.autoUpdater.checks,2,'looks for one right away')
  assert.equal(s.autoUpdater.allowDowngrade,false)
  assert.deepEqual(s.timers.live().map(t => t.ms),[FIRST_CHECK_MS,NIGHTLY_EVERY_MS])

  // The other setting keeps this one, and going back keeps the version.
  s.updater.setAutomatic(false)
  assert.equal(s.written.at(-1)[1],'{"automatic":false,"nightly":true}\n')
  item(s).click({checked:false})
  await tick()
  assert.equal(s.written.at(-1)[1],'{"automatic":false}\n')
  assert.equal(s.autoUpdater.feeds.at(-1).url,FEED)
  assert.match(s.dialog.shown.at(-1).detail,/You keep Azaris 1\.2\.3/)
  assert.deepEqual(s.timers.live(),[],'automatic checks stay off')
})

test('switching stops a download of the other kind, and says so when it is already done', async () => {
  const toggle = async (s,checked) => { s.updater.menuItems().find(i => i.label === 'Get Nightly Updates').click({checked}); await tick(); await tick() }
  for (const nightly of [true,false]) {
    const files = nightly ? [] : [[join(USER,'updates.json'),'{"automatic":true,"nightly":true}\n']]
    let stop
    const cancelled = [], ended = new Promise((_,reject) => { stop = reject })
    const s = setup({files, responses:[0,0], autoUpdater:fakeAutoUpdater({result:{downloadPromise:ended,
      cancellationToken:{cancel() { cancelled.push(true); stop(Error('cancelled')) }}}})})
    await s.updater.check()
    s.autoUpdater.emit('update-available',{version:'1.3.0'})
    await toggle(s,nightly)
    assert.equal(cancelled.length,1)
    assert.equal(s.updater.state().kind,'idle')
    assert.equal(s.autoUpdater.checks,2,'looks for the right kind')
    assert.equal(s.autoUpdater.feeds.at(-1).url,nightly ? NIGHTLY_FEED : FEED)

    const done = setup({files, responses:[0,0]})
    await done.updater.check()
    done.autoUpdater.emit('update-downloaded',{version:'1.3.0'})
    await toggle(done,nightly)
    assert.equal(done.updater.nightly(),nightly)
    assert.deepEqual(done.updater.state(),{kind:'ready', version:'1.3.0'},'it is still going to install')
    assert.match(done.dialog.shown.at(-1).detail,/1\.3\.0 is already downloaded and installs when you quit/)
    assert.equal(done.autoUpdater.checks,1)
  }
})

test('nightly updates survive a restart, and only an official build has them', async () => {
  let time = 1e6
  const files = [[join(USER,'updates.json'),'{"automatic":true,"nightly":true}\n']]
  const s = setup({files, deps:{now:() => time}})
  s.updater.workspaceOpened('local')
  await s.updater.check()
  assert.deepEqual(s.autoUpdater.feeds,[{provider:'generic', url:NIGHTLY_FEED, channel:'latest'}])
  time += NIGHTLY_STALE_MS
  s.updater.checkIfStale()
  await tick()
  assert.equal(s.autoUpdater.checks,2)
  // Anything but true in the file is the regular feed.
  for (const text of ['{"nightly":"true"}','{"nightly":1}','null','{oops']) {
    assert.equal(setup({files:[[join(USER,'updates.json'),text]]}).updater.nightly(),false)
  }
  const dev = setup({files, app:{isPackaged:false}})
  assert.equal(dev.updater.nightly(),false)
  assert.equal(dev.updater.menuItems().length,1)
})

test('a missing electron-updater is safe: no crash, a clear manual message', async () => {
  const s = setup({loadError:Object.assign(Error("Cannot find module 'electron-updater'"),{code:'MODULE_NOT_FOUND'})})
  s.updater.workspaceOpened('local')
  s.timers.fire('timeout')
  await tick()
  assert.deepEqual(s.dialog.shown,[])
  await s.updater.check({manual:true})
  assert.equal(s.loads(),1,'a failed load is not retried')
  assert.equal(s.dialog.shown.at(-1).message,'Updates are not available')
  assert.equal(s.updater.state().kind,'idle')
})

test('manual checks report up to date and errors; automatic errors stay quiet', async () => {
  const s = setup()
  await s.updater.check({manual:true})
  s.autoUpdater.emit('checking-for-update')
  assert.equal(s.updater.state().kind,'checking')
  assert.equal(s.updater.menuItems()[0].enabled,false)
  s.autoUpdater.emit('update-not-available',{version:'1.2.3'})
  assert.equal(s.dialog.shown.at(-1).message,"You're up to date")
  assert.match(s.dialog.shown.at(-1).detail,/1\.2\.3/)

  s.autoUpdater.emit('error',Error('net::ERR_INTERNET_DISCONNECTED'))
  assert.equal(s.dialog.shown.length,1,'not manual: no dialog')
  assert.equal(s.updater.state().kind,'error')

  await s.updater.check({manual:true})
  s.autoUpdater.emit('error',Error('net::ERR_NAME_NOT_RESOLVED\nstack'))
  assert.equal(s.dialog.shown.at(-1).message,"Couldn't check for updates")
  assert.doesNotMatch(s.dialog.shown.at(-1).detail,/stack/)

  const failing = setup({autoUpdater:fakeAutoUpdater({result:Error('offline')})})
  await failing.updater.check({manual:true})
  assert.equal(failing.dialog.shown.at(-1).message,"Couldn't check for updates")
  await failing.updater.check()
  assert.equal(failing.dialog.shown.length,1)
})

test('a rejected background download is logged, not left unhandled', async () => {
  const logs = []
  const s = setup({autoUpdater:fakeAutoUpdater({result:{downloadPromise:Promise.reject(Error('disk full'))}}),
    deps:{log:m => logs.push(m)}})
  await s.updater.check()
  await tick()
  assert.ok(logs.some(m => m.includes('disk full')))
})

test('copies outside Applications skip checks and say why on request', async () => {
  const s = setup({app:{isInApplicationsFolder:() => false}})
  await s.updater.check()
  await s.updater.check({manual:true})
  assert.equal(s.loads(),0)
  assert.equal(s.dialog.shown.at(-1).message,'Move Azaris to Applications?')
})

test('a copy outside Applications offers to move as it opens, until told not to ask again', async () => {
  const declined = join(USER,'move-to-applications-declined')
  const outside = {isInApplicationsFolder:() => false}
  let moves = 0
  const yes = setup({app:{...outside,moveToApplicationsFolder:() => { moves++; return true }},responses:[0]})
  await yes.updater.offerMoveOnce()
  assert.equal(moves,1)
  const no = setup({app:outside,responses:[{response:1,checkboxChecked:false},{response:1,checkboxChecked:true}]})
  await no.updater.offerMoveOnce()
  assert.deepEqual(no.written,[])
  assert.equal(no.dialog.shown[0].checkboxLabel,'Don’t ask again')
  await no.updater.offerMoveOnce()
  assert.deepEqual(no.written,[[declined,'']])
  await no.updater.offerMoveOnce()
  assert.equal(no.dialog.shown.length,2)
  // Asked for by hand it still answers, without the checkbox.
  await no.updater.check({manual:true})
  assert.equal(no.dialog.shown[2].checkboxLabel,undefined)
  for (const quiet of [setup(), setup({app:{isInApplicationsFolder() { throw Error('no') }}}),
    setup({app:outside,deps:{loadPackage:() => ({})}}), setup({app:outside,files:[[declined,'']]})]) {
    await quiet.updater.offerMoveOnce()
    assert.deepEqual(quiet.dialog.shown,[])
  }
})

test('a downloaded update is announced once and never restarts on its own', async () => {
  const s = setup({responses:[1]})
  await s.updater.check()
  s.autoUpdater.emit('update-available',{version:'1.3.0'})
  s.autoUpdater.emit('download-progress',{percent:41.6})
  assert.deepEqual(s.updater.state(),{kind:'downloading', version:'1.3.0', percent:42})
  assert.equal(s.updater.menuItems()[0].label,'Downloading 1.3.0 (42%)…')
  // Asking during a download does not start another check.
  await s.updater.check({manual:true})
  assert.equal(s.autoUpdater.checks,1)
  assert.match(s.dialog.shown.at(-1).message,/Downloading/)

  s.autoUpdater.emit('update-downloaded',{version:'1.3.0'})
  await tick()
  assert.deepEqual(s.ready,['1.3.0'])
  assert.equal(s.dialog.shown.length,1,'nothing interrupts the owner')
  s.updater.menuItems()[0].click()
  await tick()
  const prompt = s.dialog.shown.at(-1)
  assert.equal(prompt.message,'Azaris 1.3.0 is ready to install')
  assert.deepEqual(prompt.buttons,['Restart to Update','Later'])
  assert.equal(prompt.cancelId,1)
  assert.match(prompt.detail,/unsaved changes/)
  assert.deepEqual(s.closes,[])
  assert.deepEqual(s.autoUpdater.installs,[])
  assert.equal(s.autoUpdater.autoInstallOnAppQuit,true)

  // Same version again: no second prompt. Later checks do nothing while ready.
  const count = s.dialog.shown.length
  s.autoUpdater.emit('update-downloaded',{version:'1.3.0'})
  s.autoUpdater.emit('error',Error('late'))
  await s.updater.check()
  await tick()
  assert.equal(s.dialog.shown.length,count)
  assert.deepEqual(s.ready,['1.3.0'])
  assert.equal(s.updater.state().kind,'ready')
  assert.equal(s.updater.menuItems()[0].label,'Restart to Update to 1.3.0…')
})

test('restart closes workspaces first and cancels if one keeps its changes', async () => {
  const kept = setup({closeResult:false, responses:[0]})
  await kept.updater.check()
  kept.autoUpdater.emit('update-downloaded',{version:'1.3.0'})
  kept.updater.menuItems()[0].click()
  await tick(); await tick()
  assert.equal(kept.closes.length,1)
  assert.deepEqual(kept.autoUpdater.installs,[])
  assert.equal(kept.updater.state().kind,'ready','still installable later')

  const ok = setup({responses:[1,0]})
  await ok.updater.check()
  ok.autoUpdater.emit('update-downloaded',{version:'1.3.0'})
  ok.updater.menuItems()[0].click()
  await tick()
  assert.deepEqual(ok.autoUpdater.installs,[])
  ok.updater.menuItems()[0].click()
  await tick(); await tick()
  assert.deepEqual(ok.autoUpdater.installs,[[false,true]])
  assert.equal(await ok.updater.install(),false,'only once per run')
})

test('coming back to the app checks again once the last check is old', async () => {
  let now = 1_000_000
  const s = setup({deps:{now:() => now}})
  s.updater.checkIfStale()
  s.updater.workspaceOpened('live')
  s.updater.checkIfStale()
  await tick()
  assert.equal(s.autoUpdater.checks,0,'the first check keeps its own time')
  s.timers.fire('timeout')
  await tick()
  now += STALE_MS-1
  s.updater.checkIfStale()
  assert.equal(s.autoUpdater.checks,1)
  now++
  s.updater.checkIfStale()
  await tick()
  assert.equal(s.autoUpdater.checks,2)
  now += STALE_MS
  s.setOnline(false)
  s.updater.checkIfStale()
  s.setOnline(true)
  s.updater.setAutomatic(false)
  s.updater.checkIfStale()
  assert.equal(s.autoUpdater.checks,2)
})

// main.cjs wiring, run with fake Electron like switcher.test.cjs.
function mainHarness({official = true, platform = 'darwin', unloadAnswer = 0, answers = [0], docker = {}} = {}) {
  const {natives, views:windows, BaseWindow, View} = fakeWindows()
  const handlers = new Map(), menus = [], syncDialogs = [], notes = []
  class Note extends EventEmitter {
    constructor(options) { super(); this.options = options; notes.push(this) }
    static isSupported() { return true }
    show() {}
    close() {}
  }
  const autoUpdater = fakeAutoUpdater(), icons = [], about = []
  const dialog = fakeDialog(answers)
  class Window extends View {
    constructor(options) {
      super(options)
      Object.assign(this.webContents,{
        setWindowOpenHandler:fn => { this.popup = url => fn({url}).action },
        sent:[], send(...args) { this.sent.push(args) }, getUserAgent:() => 'Electron/44', setUserAgent() {},
        loadURL:async url => { this.webContents.mainFrame = {url} },
      })
    }
  }
  const app = Object.assign(new EventEmitter(),{
    isPackaged:official, getVersion:() => '1.2.3', isInApplicationsFolder:() => true, name:'Azaris Community',
    dock:{setIcon:path => icons.push(path)}, setAboutPanelOptions:options => about.push(options),
    getPath:() => '/nonexistent-user-data', quit:() => {}, requestSingleInstanceLock:() => true, whenReady:() => ({then:fn => fn()}),
  })
  const electron = {
    app, BaseWindow, WebContentsView:Window, Notification:Note, screen:{getAllDisplays:() => []}, dialog:{...dialog, showMessageBoxSync:() => { syncDialogs.push(1); return unloadAnswer }},
    ipcMain:{handle:(key,fn) => handlers.set(key,fn), on(){}, removeHandler:key => handlers.delete(key)},
    shell:{openExternal:async () => {}},
    protocol:{registerSchemesAsPrivileged(){}},
    session:{fromPartition:() => ({setPermissionRequestHandler(){},setPermissionCheckHandler(){},protocol:{isProtocolHandled:() => false,handle(){}}})},
    Menu:{buildFromTemplate:t => t, setApplicationMenu:m => menus.push(m)},
  }
  const timers = fakeTimers()
  let loads = 0
  const wrapped = {createUpdater:deps => updaterModule.createUpdater({...deps,
    timers, log:() => {},
    loadPackage:() => ({azarisOfficialRelease:true}),
    readText:path => { if (path === join(RES,'app-update.yml')) return yml(); throw Error('ENOENT') },
    writeText:() => {},
    loadUpdater:() => { loads++; return autoUpdater },
  })}
  const services = {...runtime,
    locate:async mode => ({port:runtime.ports[mode]}), findRunning:async () => null,
    startReplay:() => ({ready:Promise.resolve(runtime.ports.replay), stop(){}}),
    versionOf:async () => '1.2.3', entrance:async (_mode,port) => runtime.origin(port)+'/',
    dockerAction:() => assert.fail('unexpected Docker request'), computerMissing:async () => false,startMemory:async () => false, ...docker,
  }
  runInNewContext(readFileSync(join(desktop,'main.cjs'),'utf8'),{URL,URLSearchParams,
    process:{...process, platform, arch:'arm64', resourcesPath:RES}, __dirname:desktop, console, setTimeout, clearTimeout, AbortController,
    require:id => id === 'electron' ? electron : id === './runtime.cjs' ? services
      : id === join(desktop,'updater.cjs') ? wrapped
      // A build without the Mac module.
      : id === join(desktop,'mac-access.cjs') ? {createMacAccess:deps => macAccess.createMacAccess({...deps, exists:() => false}),
        createLocalAccess:deps => macAccess.createLocalAccess({...deps, exists:() => false})}
      : require(id),
  })
  const [picker] = windows
  const ask = (name,mode) => handlers.get('community:'+name)({sender:picker.webContents, senderFrame:picker.webContents.mainFrame},mode)
  const open = mode => ask('open',mode)
  const appMenu = () => menus.at(-1)[0].submenu
  return {icons, about, natives, ask, windows, menus, handlers, appMenu, open, timers, autoUpdater, dialog, syncDialogs, notes, loads:() => loads}
}

test('main: the Mac app menu carries the update items and nothing loads at launch', async () => {
  const h = mainHarness()
  const labels = h.appMenu().map(i => i.label ?? i.role ?? i.type)
  assert.ok(labels.includes('Check for Updates…'))
  assert.ok(labels.includes('Check for Updates Automatically'))
  assert.equal(labels.at(-1),'Quit Azaris')
  assert.ok(labels.includes('About Azaris'))
  assert.equal(h.loads(),0)
  assert.deepEqual(h.timers.pending,[])
  await h.open('replay')
  assert.deepEqual(h.timers.pending,[],'Replay alone stays offline')
  await h.open('local')
  assert.equal(h.timers.live().length,2)
  assert.equal(h.loads(),0)

  // State changes rebuild the menu.
  h.timers.fire('timeout')
  await tick()
  h.autoUpdater.emit('update-downloaded',{version:'2.0.0'})
  assert.ok(h.appMenu().some(i => i.label === 'Restart to Update to 2.0.0…'))
})

test('nightly is asked about once at a time, and only an official build has a channel', async () => {
  const s = setup({responses:[1,0]})
  assert.deepEqual(s.updater.channel(),{version:'1.2.3', nightly:false})
  await Promise.all([s.updater.chooseNightly(true),s.updater.chooseNightly(true)])
  assert.equal(s.dialog.shown.length,1)
  assert.equal(s.updater.channel().nightly,false,'canceled')
  await s.updater.chooseNightly(true)
  assert.deepEqual(s.updater.channel(),{version:'1.2.3', nightly:true})
  assert.equal(setup({app:{isPackaged:false}}).updater.channel(),null)
})

test('main: nightly updates show in the title, the menu, the Dock and Settings, and go away again', async () => {
  const h = mainHarness({answers:[1,0,0]})
  await h.open('local')
  const local = h.windows[1]
  const call = (name,...args) => h.handlers.get('workspace:'+name)({sender:local.webContents, senderFrame:local.webContents.mainFrame},...args)
  const plain = value => JSON.parse(JSON.stringify(value))
  const about = () => h.appMenu()[0].label
  const title = h.natives[0].title
  assert.deepEqual(plain(call('channel')),{version:'1.2.3', nightly:false})
  assert.deepEqual(h.icons,[],'the regular icon is the bundle’s own')
  assert.equal((await call('nightly',true)).nightly,false,'the owner said no')
  assert.deepEqual([h.natives[0].title,about(),h.icons.length],[title,'About Azaris',0])
  assert.equal((await call('nightly',true)).nightly,true)
  assert.deepEqual([h.natives[0].title,about()],[title+' (Nightly)','About Azaris Nightly'])
  assert.match(h.icons.at(-1),/dock-nightly\.png$/)
  assert.equal(h.about.at(-1).applicationName,'Azaris Nightly')
  assert.deepEqual(plain(local.webContents.sent.filter(([name]) => name === 'workspace:channel-changed')),
    [['workspace:channel-changed',{version:'1.2.3', nightly:true}]])
  // Anything but true from the page means off.
  assert.equal((await call('nightly','yes')).nightly,false)
  assert.deepEqual([h.natives[0].title,about()],[title,'About Azaris'])
  assert.match(h.icons.at(-1),/dock\.png$/)
})

test('main: development builds keep only an explaining manual item and never schedule', async () => {
  const h = mainHarness({official:false})
  assert.deepEqual(Array.from(h.appMenu().filter(i => /Update/.test(i.label ?? ''))).map(i => i.label),['Check for Updates…'])
  await h.open('local')
  assert.deepEqual(h.timers.pending,[])
  assert.equal(h.loads(),0)
  const linux = mainHarness({official:false, platform:'linux'})
  assert.ok(!JSON.stringify(linux.menus.at(-1)).includes('Update'))
})

test('main: restarting to update keeps a window whose page chooses to keep editing', async () => {
  const h = mainHarness({unloadAnswer:0})
  await h.open('local')
  await h.open('live')
  const [, local, live] = h.windows
  live.dirty = true
  h.timers.fire('timeout')
  await tick()
  h.autoUpdater.emit('update-downloaded',{version:'2.0.0'})
  assert.equal(h.notes[0].options.title,'Azaris 2.0.0 is ready')
  assert.equal(local.isDestroyed(),false,'nothing closes until the owner says so')
  h.notes[0].emit('click')
  await tick(); await tick(); await tick()
  assert.equal(live.isDestroyed(),false,'unsaved work stays open')
  assert.equal(local.isDestroyed(),false,'the one in front is asked before anything closes')
  assert.equal(h.syncDialogs.length,1)
  assert.deepEqual(h.autoUpdater.installs,[])
})

test('main: restarting to update closes every workspace then installs', async () => {
  const h = mainHarness({unloadAnswer:1})
  await h.open('local')
  await h.open('live')
  const [, local, live] = h.windows
  live.dirty = true
  h.timers.fire('timeout')
  await tick()
  h.autoUpdater.emit('update-downloaded',{version:'2.0.0'})
  assert.equal(h.notes[0].options.title,'Azaris 2.0.0 is ready')
  assert.equal(local.isDestroyed(),false,'nothing closes until the owner says so')
  h.notes[0].emit('click')
  await tick(); await tick(); await tick()
  assert.equal(local.isDestroyed(),true)
  assert.equal(live.isDestroyed(),true)
  assert.equal(h.natives[0].isDestroyed(),true)
  assert.deepEqual(h.autoUpdater.installs,[[false,true]])
})

test('main: a page learns only how far the update is, and can restart into it', async () => {
  const h = mainHarness()
  await h.open('local')
  h.timers.fire('timeout')
  await tick()
  h.autoUpdater.emit('update-downloaded',{version:'2.0.0'})
  const [picker, local] = h.windows
  assert.deepEqual([...h.handlers.keys()].sort(),['community:cancel','community:check','community:open','web-place:computer','workspace:badge','workspace:browser','workspace:channel','workspace:cloud','workspace:install','workspace:mac','workspace:nightly','workspace:notify','workspace:update'])
  const call = (name,win) => h.handlers.get('workspace:'+name)({sender:win.webContents, senderFrame:win.webContents.mainFrame})
  assert.deepEqual({...call('update',local)},{kind:'ready', version:'2.0.0'})
  assert.throws(() => call('install',picker),/Invalid/)
  assert.deepEqual(JSON.parse(JSON.stringify(local.webContents.sent.at(-1))),['workspace:update-changed',{kind:'ready', version:'2.0.0'}])
  assert.equal(await call('install',local),true)
  assert.deepEqual(h.autoUpdater.installs,[[false,true]])
  const preload = readFileSync(join(desktop,'picker/preload.cjs'),'utf8')
  const updater = readFileSync(join(desktop,'updater.cjs'),'utf8')
  assert.doesNotMatch(preload,/update/i)
  // electron-updater's name for what stops a download. It is no secret.
  assert.doesNotMatch(updater.replaceAll('cancellationToken',''),/ipcMain|webContents|contextBridge|token/i)
})

test('main: while an update runs the welcome screen says so, and it can be canceled', async () => {
  const actions = []
  const h = mainHarness({docker:{versionOf:async () => '1.0.0', dockerAction:(_res,_state,mode,action,{report,signal}) => new Promise((resolve,reject) => {
    actions.push([mode,action])
    report({building:true,steps:4})
    signal.addEventListener('abort',() => reject(Object.assign(Error('Canceled'),{code:'CANCELED'})))
  })}})
  const opening = h.open('live')
  await tick(); await tick()
  assert.deepEqual(actions,[['live','update']])
  assert.deepEqual({...await h.ask('check','live')},{working:'update',minutes:0,steps:4,quiet:false,canStop:true})
  await h.ask('cancel','live')
  assert.deepEqual({...await opening},{})
  assert.equal(await h.ask('check','live'),'running')
  assert.equal(h.windows.length,2,'the workspace from before opens')
  assert.equal(h.dialog.shown.length,1,'only the question before it')
})

test('main: a workspace without the agents\u2019 computer says so, and the next start offers to set it up', async () => {
  const actions = []
  let missing = true, computer = false
  const docker = {computerMissing:async () => missing, dockerAction:async (_res,_state,mode,action) => { actions.push([mode,action]); return {computer} }}
  const first = mainHarness({answers:[0], docker:{...docker, locate:async () => actions.length ? {port:runtime.ports.live} : null}})
  assert.deepEqual({...await first.open('live')},{})
  assert.deepEqual(actions,[['live','start']])
  assert.deepEqual(first.dialog.shown.map(box => box.message),['Commands and files are off for now'])
  computer = true
  const next = mainHarness({docker})
  assert.deepEqual({...await next.open('live')},{})
  assert.deepEqual(actions.at(-1),['live','update'])
  assert.deepEqual(next.dialog.shown.map(box => box.message),['Set up your agents’ computer?'])
  const later = mainHarness({docker, answers:[1]})
  await later.open('live')
  assert.equal(actions.length,2)
})
