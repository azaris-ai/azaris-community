const {test} = require('node:test')
const assert = require('node:assert/strict')
const {EventEmitter} = require('node:events')
const {mkdtempSync,readFileSync,rmSync} = require('node:fs')
const {tmpdir} = require('node:os')
const {join} = require('node:path')
const {runInNewContext} = require('node:vm')
const runtime = require('../runtime.cjs')
const macAccess = require('../mac-access.cjs')
const {fakeWindows} = require('./fake-window.cjs')

const desktop = join(__dirname,'..')
const read = file => readFileSync(join(desktop,file),'utf8')

test('picker targets are three exact paths on this workspace origin', () => {
  const base = runtime.origin(3212)
  for (const mode of ['local','live','replay']) {
    assert.equal(runtime.pickerTarget(base+'/__azaris/workspaces/'+mode,base),mode)
  }
  for (const path of ['','Live','cloud','local/','local#','live?','replay?mode=live','%6Cocal',
    'local/../live','local#live','local\n','../','live/setup']) {
    assert.equal(runtime.pickerTarget(base+'/__azaris/workspaces/'+path,base),undefined)
  }
  for (const host of ['http://localhost:3212',runtime.origin(3210),'https://azaris.ai',
    'http://user@127.0.0.1:3212','file://','']) {
    assert.equal(runtime.pickerTarget(host+'/__azaris/workspaces/live',base),undefined)
  }
})

// Run the actual registered handlers with in-memory windows. No Electron,
// browser, network, local service or Docker daemon is involved.
function harness(startReplay = () => assert.fail('unexpected Replay start'),{isPackaged = true,stamp = {azarisCloudTarget:'beta'},running = false,service = true,changed = false,version = '0.0.0',port = 3212,appVersion = '0.0.0',platform = 'darwin',displays = [{workArea:{x:0,y:0,width:1920,height:1080}}],userData = '/nonexistent-user-data',onDocker = () => assert.fail('unexpected Docker request'),startMemory = async () => false,stopStops = false,entrance = async (_mode,port) => runtime.origin(port)+'/'} = {}) {
  const {natives,views:windows,BaseWindow,View} = fakeWindows()
  const handlers = new Map()
  const external = []
  const shown = [], badges = [], permissions = new Map(), requests = [], cookies = []
  const cloud = {asked:[],discard:0, origins:[], opened:[],links:[],clears:0,disposals:0,confirmations:[],choice:0}
  let menu
  const cloudModule = {createCloud: ({origin,opened,kept,createPage,present,navigated,systemPreferences}) => {
    cloud.origins.push(origin)
    Object.assign(cloud,{kept,opens:opened,given:{systemPreferences}})
    // What the real one does with its first page: make it, then bring it forward.
    let page
    cloud.show = () => {
      if (!page) {
        opened(page = createPage({title:'Azaris Cloud',webPreferences:{}}))
        page.once('closed',() => { page = undefined })
      }
      present(page)
      return windows.find(view => view.webContents === page.webContents)
    }
    cloud.at = path => { cloud.path = path; navigated(origin+path) }
    return {
      open:async intent => { cloud.opened.push(intent) },
      show:() => cloud.show(),
      handleLink:raw => cloud.links.push(raw),
      closeSession:async () => { cloud.clears++ },
      closeWindows:async () => { page?.destroy(); return true },
      path:() => cloud.path, inApp:() => Boolean(cloud.path?.startsWith('/app')), busy:() => Boolean(cloud.busy),
      dispose:() => { cloud.disposals++ },
    }
  }}
  const started = []
  class Window extends View {
    constructor(options) {
      super(options)
      this.messages = []
      this.loads = []
      Object.assign(this.webContents,{
        userAgent: 'Electron/44',
        getUserAgent() { return this.userAgent },
        setUserAgent(value) { this.userAgent = value },
        setWindowOpenHandler: fn => { this.popup = url => fn({url}).action },
        send: (...args) => this.messages.push(args),
        loadURL: async url => { this.loads.push(url); this.webContents.mainFrame = {url} },
      })
    }
  }
  class Note extends EventEmitter {
    constructor(options) { super(); this.options = options; shown.push(this) }
    static isSupported() { return true }
    show() { this.visible = true }
    close() { this.visible = false; this.emit('close') }
  }
  const microphone = {microphone:'not-determined'}
  // As Electron does it: anyone may call it off, and then it starts over.
  function quit() {
    let off = false
    electron.app.emit('before-quit',{preventDefault:() => { off = true }})
    if (!off) electron.app.emit('will-quit')
  }
  const electron = {
    app:Object.assign(new EventEmitter(),{
      isPackaged, name:'Azaris Community', setName(name) { this.name = name }, setAppUserModelId(){}, isDefaultProtocolClient:()=>true, getVersion:()=>appVersion, getPath:()=>userData, setBadgeCount:n=>badges.push(n), setAboutPanelOptions(options) { this.about = options }, quit() { this.quits = true; quit() }, isReady:()=>true, requestSingleInstanceLock:()=>true, whenReady:()=>({then:fn=>fn()}),
    }),
    BaseWindow, WebContentsView:Window, Notification:Note,
    dialog:{showMessageBox:async (source,params) => {
      cloud.confirmations.push({source,params})
      return {response:cloud.choice}
    },showMessageBoxSync:(source,params) => {
      cloud.asked.push({source,params})
      return cloud.discard
    },showErrorBox:()=>assert.fail('unexpected error')},
    ipcMain:{handle:(key,fn)=>handlers.set(key,fn),on(){},removeHandler:key=>handlers.delete(key)},
    shell:{openExternal:async url=>external.push(url)},
    protocol:{registerSchemesAsPrivileged:schemes=>assert.equal(schemes.length,1)},
    net:{fetch:async (url,options)=>{ requests.push([url,options.credentials]); return {ok:true,json:async()=>({plans:[{plan:'standard',price:'$97/mo'}],trial_days:3})} }},
    session:{fromPartition:name=>({cookies:{get:async()=>cookies.map(name=>({name}))},fetch:()=>assert.fail('unexpected request'),setPermissionRequestHandler:fn=>permissions.set(name,{...permissions.get(name),request:fn}),setPermissionCheckHandler:fn=>permissions.set(name,{...permissions.get(name),check:fn}),protocol:{isProtocolHandled:()=>false,handle(){}}})},
    screen:{name:'screen',getAllDisplays:()=>displays}, systemPreferences:{name:'systemPreferences',getMediaAccessStatus:kind=>microphone[kind],askForMediaAccess:async kind=>{ microphone.asked = kind; return true }},
    Menu:{buildFromTemplate:t=>t,setApplicationMenu:t=>{menu=t}},
  }
  const services = {...runtime,
    locate:async mode => { started.push(mode); return service ? {port:mode === 'live' ? port : runtime.ports[mode]} : null },
    findRunning:async mode => running ? {port:runtime.ports[mode]} : null,
    startReplay, versionOf:async () => version, entrance,
    dockerAction:async (_resources,_state,mode,action) => { onDocker(mode,action); service = action !== 'stop' || !stopStops; return {computer:true} },
    computerMissing:async () => false,startMemory,
    sourceDiffers:async () => changed,
  }
  runInNewContext(read('main.cjs'),{
    process:{...process,platform,resourcesPath:desktop}, __dirname:desktop, URL, URLSearchParams, AbortController, console, setTimeout, clearTimeout,
    require:id=>id === 'electron' ? electron : id === './runtime.cjs' ? services : id === join(desktop,'cloud.cjs') ? cloudModule :
      // A build without the Mac module. test/mac-access.test.cjs covers one with it.
      id === join(desktop,'mac-access.cjs') ? {createMacAccess:deps=>macAccess.createMacAccess({...deps,exists:()=>false}), createLocalAccess:deps=>macAccess.createLocalAccess({...deps,exists:()=>false})} :
      id === join(desktop,'package.json') && isPackaged ? stamp : require(id),
  })
  function open(win,mode) {
    return handlers.get('community:open')({sender:win.webContents,senderFrame:win.webContents.mainFrame},mode)
  }
  function check(win, mode) {
    return handlers.get('community:check')({sender:win.webContents,senderFrame:win.webContents.mainFrame},mode)
  }
  // Every item in the menu bar, by its label.
  const item = label => menu.flatMap(entry=>entry.submenu ?? []).find(entry=>entry.label === label)
  const call = (win,name,value,frame = win.webContents.mainFrame,...rest) => handlers.get('workspace:'+name)({sender:win.webContents,senderFrame:frame},value,...rest)
  return {stopService:() => { service = false },moveTo:to => { port = to },windows,natives,quit,external,started,open,check,cloud,app:electron.app,menu,getMenu:()=>menu,handlers,Window,item,call,shown,badges,permissions,microphone,requests,cookies}
}

test('workspace popup only focuses the trusted chooser, including after close or reload',async () => {
  const {windows,natives,started,open,external} = harness()
  const [picker] = windows
  picker.webContents.emit('did-finish-load')
  await open(picker,'local')
  const win = windows[1]
  assert.equal(win.options.webPreferences.preload,join(desktop,'workspace-preload.cjs'))
  assert.equal(win.options.webPreferences.contextIsolation,true)
  assert.equal(win.options.webPreferences.nodeIntegration,false)
  assert.equal(win.options.webPreferences.sandbox,true)
  assert.throws(()=>open(win,'live'),/Invalid workspace request/)
  assert.equal(picker.visible,false)
  const target = runtime.origin(3211)+'/__azaris/workspaces/'
  assert.equal(win.popup(target+'local?connect=1'),'deny')
  assert.equal(picker.visible,false)
  natives[0].minimized = natives[0].focused = false
  natives[0].minimized = true
  assert.equal(win.popup(target+'live'),'deny')
  assert.equal(picker.visible,true)
  assert.equal(natives[0].focused,true)
  assert.equal(natives[0].minimized,false)
  assert.deepEqual(picker.messages,[['community:focus-mode','live']])
  assert.equal(win.popup(target+'replay'),'deny')
  assert.deepEqual(picker.messages.at(-1),['community:focus-mode','replay'])
  picker.end()
  assert.equal(win.popup(target+'live'),'deny')
  const next = windows[2]
  assert.deepEqual(next.messages,[])
  next.webContents.emit('did-finish-load')
  assert.deepEqual(next.messages,[['community:focus-mode','live']])
  next.webContents.emit('did-start-loading')
  win.popup(target+'local')
  win.popup(target+'replay')
  next.webContents.emit('did-finish-load')
  assert.deepEqual(next.messages.at(-1),['community:focus-mode','replay'])
  assert.deepEqual(started,['local'])
  assert.deepEqual(external,[])
  await open(next,'live')
  assert.deepEqual(started,['local','live'])
})

test('picker preload focus requests cannot invoke the open handler',()=>{
  const focused = []
  const ipcRenderer = Object.assign(new EventEmitter(),{invoke:()=>assert.fail('unexpected IPC')})
  const contextBridge = {exposeInMainWorld(){}}
  const buttons = runtime.modes.map(mode=>({dataset:{mode},focus:()=>focused.push(mode)}))
  runInNewContext(read('picker/preload.cjs'),{
    require:()=>({ipcRenderer,contextBridge}),document:{querySelectorAll:()=>buttons},
  })
  for (const mode of ['cloud','live','replay','other']) ipcRenderer.emit('community:focus-mode',{},mode)
  assert.deepEqual(focused,['live','replay'])
})

test('picker only opens the fixed Docker link externally',()=>{
  const {windows,external,started} = harness()
  const [picker] = windows
  const cloud = 'https://www.docker.com/products/docker-desktop/'
  assert.ok(read('picker/index.html').includes('href="'+cloud+'" target="_blank" rel="noopener noreferrer"'))
  for (const url of [cloud+'?data=test',cloud+'#abc',cloud+'/', 'https://azaris.ai/app','https://example.org','file:///tmp',cloud]) {
    assert.equal(picker.popup(url),'deny')
  }
  assert.deepEqual(external,[cloud])
  assert.deepEqual(started,[])
})

const tick = () => new Promise(resolve => setImmediate(resolve))
const beta = 'https://beta.azaris.ai'
const production = {isPackaged:true,stamp:{azarisCloudTarget:'production'}}
const pickerLink = (picker,id) => picker.webContents.mainFrame.url+'#cloud/'+id

test('Cloud is lazy, separate from local launches and only takes fixed picker links',async () => {
  const {windows,cloud,started,external,app} = harness()
  const [picker] = windows
  app.emit('open-url',{preventDefault(){}},'azaris-community://signin?s=stale')
  app.emit('second-instance',{},['app','azaris-community://signin?s=stale'])
  assert.deepEqual(cloud.origins,[])
  assert.deepEqual(cloud.links,[])
  for (const url of [beta+'/app',beta+'/app/settings#plan',beta+'/signup','https://azaris.ai/signup','#cloud/signin',
    pickerLink(picker,''),pickerLink(picker,'signin?x'),pickerLink(picker,'Signin'),pickerLink(picker,'import'),
    pickerLink(picker,'signin').replace('#','?cloud=production#'),'https://beta.azaris.ai.evil.example/#cloud/signin',
    'azaris-community://signin?s=anything']) {
    assert.equal(picker.popup(url),'deny')
  }
  assert.deepEqual(cloud.origins,[])
  assert.equal(picker.popup(pickerLink(picker,'upgrade')),'deny')
  assert.deepEqual(cloud.origins,[])
  for (const id of ['signup','signin']) {
    assert.ok(read('picker/index.html').includes('href="#cloud/'+id+'"'))
    assert.equal(picker.popup(pickerLink(picker,id)),'deny')
    await tick()
  }
  assert.deepEqual(cloud.origins,[beta])
  assert.deepEqual(cloud.opened,['signup','signin'])
  assert.deepEqual(external,[])
  assert.deepEqual(started,[])
})

test('the welcome screen signs a new person up, and takes a signed-in one to their Cloud',async () => {
  const {windows,cloud,cookies} = harness()
  const [picker] = windows
  picker.popup(pickerLink(picker,'signup'))
  await tick()
  // They closed the form without an account, so they can still make one.
  picker.popup(pickerLink(picker,'signup'))
  await tick()
  assert.deepEqual(cloud.opened,['signup','signup'])
  cookies.push('sb-abc-auth-token')
  picker.popup(pickerLink(picker,'signup'))
  await tick()
  assert.deepEqual(cloud.opened,['signup','signup','signin'])
})

test('local renderer may request a Cloud action but cannot supply a URL, user data or a checkout',async () => {
  const {windows,natives,cloud,open,started,external} = harness()
  await open(windows[0],'live')
  const live = windows[1]
  const base = runtime.origin(3212)+'/__azaris/cloud/'
  for (const path of ['','signin#','upgrade?','signin?email=fixture','app/','upgrade?next=/app',
    'signup#x','%61pp','checkout','disconnect','logout','upgrade/../app']) {
    assert.equal(live.popup(base+path),'deny')
  }
  live.popup(runtime.origin(3211)+'/__azaris/cloud/app')
  assert.equal(cloud.confirmations.length,0)
  cloud.choice = 1
  live.popup(base+'upgrade')
  await tick()
  assert.equal(cloud.confirmations[0].source,natives[0])
  assert.deepEqual(cloud.origins,[])
  cloud.choice = 0
  for (const intent of ['signin','signup','app','upgrade']) {
    live.popup(base+intent)
    await tick()
  }
  assert.deepEqual(cloud.opened,['signin','signup','app','upgrade'])
  assert.deepEqual(cloud.origins,[beta])
  assert.deepEqual(external,[])
  assert.deepEqual(started,['live'])
  assert.equal(live.visible,true)
  // Signed in, it only switches. Taking a profile there is still asked about.
  cloud.path = '/app/chat/scout'
  const asked = cloud.confirmations.length
  live.popup(base+'app')
  await tick()
  assert.deepEqual([cloud.opened.length,cloud.confirmations.length],[5,asked])
  live.popup(base+'import')
  await tick()
  assert.equal(cloud.confirmations.length,asked+1)
})

test('a packaged production stamp moves every entry point and label to production together',async () => {
  const {windows,cloud,open,menu,external} = harness(undefined,production)
  const [picker] = windows
  await open(picker,'live')
  assert.match(windows[1].webContents.userAgent,/ AzarisCloud\/production$/)
  windows[1].popup(runtime.origin(3212)+'/__azaris/cloud/app')
  await tick()
  assert.equal(cloud.confirmations[0].params.message,'Open Azaris Cloud?')
  assert.deepEqual(cloud.opened,['app'])
  assert.equal(new URL(picker.webContents.mainFrame.url).search,'?cloud=production')
  picker.popup(pickerLink(picker,'signin'))
  await tick()
  assert.equal(picker.popup(pickerLink(picker,'signin').replace('?cloud=production','')),'deny')
  assert.deepEqual(external,[])
  assert.deepEqual(cloud.origins,['https://azaris.ai'])
  assert.deepEqual(cloud.opened,['app','signin'])
  const labels = menu.find(item=>item.label==='Cloud').submenu.map(item=>item.label)
  assert.equal(labels[0],'Open Azaris Cloud')
  assert.doesNotMatch(labels.join(),/beta/i)
  // The owner has agreed once. From here on it is only switching.
  windows[1].popup(runtime.origin(3212)+'/__azaris/cloud/app')
  await tick()
  assert.equal(cloud.confirmations.length,1)
  assert.equal(cloud.opened.at(-1),'app')
})

test('production explains that profile import is unavailable and never opens Cloud for it',async () => {
  const {windows,natives,cloud,open} = harness(undefined,production)
  await open(windows[0],'live')
  const link = runtime.origin(3212)+'/__azaris/cloud/'
  windows[1].popup(link+'import')
  windows[1].popup(link+'import') // one dialog at a time
  await tick()
  assert.equal(cloud.confirmations.length,1)
  const [{source,params}] = cloud.confirmations
  assert.equal(source,natives[0])
  assert.match(params.message,/import isn’t available/)
  assert.match(params.detail,/Nothing was sent/)
  assert.deepEqual([...params.buttons],['OK'])
  assert.deepEqual(cloud.origins,[])
  windows[1].popup(link+'signin')
  await tick()
  assert.deepEqual(cloud.opened,['signin'])
})

test('unpackaged, unstamped and malformed builds open production',async () => {
  for (const options of [{isPackaged:false},{stamp:{}},{stamp:{azarisCloudTarget:'https://beta.azaris.ai'}},
    {stamp:{azarisOfficialRelease:true}}]) {
    const {windows,cloud,menu} = harness(undefined,options)
    const [picker] = windows
    assert.equal(new URL(picker.webContents.mainFrame.url).search,'?cloud=production')
    picker.popup(pickerLink(picker,'signin'))
    await tick()
    assert.deepEqual(cloud.origins,['https://azaris.ai'])
    assert.equal(menu.find(item=>item.label==='Cloud').submenu[0].label,'Open Azaris Cloud')
  }
})

test('app menu, OS handoffs and clearing use the same Cloud client without sending tokens to the picker',async () => {
  const {windows,cloud,app,menu,quit} = harness()
  const items = menu.find(item=>item.label==='Cloud').submenu.filter(item=>item.click)
  for (const item of items) { item.click(); await tick() }
  assert.deepEqual(cloud.opened,['app','signup','upgrade'])
  assert.equal(cloud.clears,1)
  const link = 'azaris-community://signin?token_hash=fixture'
  let prevented = false
  app.emit('open-url',{preventDefault(){prevented=true}},link)
  app.emit('second-instance',{},['app',link])
  app.emit('second-instance',{},['app',link,link])
  app.emit('open-url',{preventDefault(){}},'azaris-desktop://signin?token_hash=fixture')
  app.emit('open-url',{preventDefault(){}},link+'a'.repeat(2100))
  assert.equal(prevented,true)
  assert.deepEqual(cloud.links,[link,link])
  assert.deepEqual(windows[0].messages,[])
  quit()
  await tick()
  app.emit('open-url',{preventDefault(){}},link)
  assert.equal(cloud.links.length,2)
  assert.equal(cloud.disposals,1)
})

test('Replay shows as running only after this desktop instance has started it',async () => {
  let starts = 0
  const {windows,open,check,started,external} = harness(() => {
    starts++
    return {ready:Promise.resolve(3214)}
  })
  const [picker] = windows
  assert.equal(await check(picker,'replay'),'included')
  assert.equal(starts,0)
  await open(picker,'replay')
  assert.equal(await check(picker,'replay'),'running')
  await open(picker,'replay')
  assert.equal(starts,1)
  assert.equal(windows.length,2)
  assert.deepEqual(started,[])
  assert.deepEqual(external,[])
})

test('launch reopens a running workspace and skips the welcome screen',async () => {
  const {windows,natives,started,item} = harness(undefined,{running:true})
  const [picker] = windows
  assert.notEqual(picker.visible,true)
  await tick()
  await tick()
  assert.equal(windows.length,2)
  assert.equal(windows[1].visible,true)
  assert.deepEqual([natives.length,natives[0].title],[1,'Azaris'])
  assert.notEqual(picker.visible,true)
  assert.deepEqual(started,['live'])
  natives[0].hide()
  item('Azaris').click()
  assert.equal(windows[1].visible,true)
  assert.equal(windows.length,2)
})

test('first launch waits for a click, then sets up Live without a second prompt',async () => {
  const actions = []
  const {windows,open,cloud,started} = harness(undefined,{service:false,onDocker:(...args)=>actions.push(args)})
  const [picker] = windows
  await tick()
  assert.equal(picker.visible,true)
  assert.deepEqual(started,[])
  assert.deepEqual(actions,[])
  assert.equal((await open(picker,'live')).error,undefined)
  assert.deepEqual(actions,[['live','start']])
  assert.equal(cloud.confirmations.length,0)
  assert.equal(windows[1].visible,true)
})

test('the menu keeps the offline demo and drops Local',async () => {
  const {windows,natives,menu,started} = harness(() => ({ready:Promise.resolve(3214),stop(){}}))
  const labels = menu.flatMap(item=>item.submenu ?? []).map(item=>item.label).filter(Boolean)
  assert.doesNotMatch(labels.join(),/Local|Live|Choose/)
  menu.find(item=>item.role==='help').submenu[0].click()
  await tick()
  // It has a window of its own, which really closes.
  assert.deepEqual([natives.length,natives[1].title,windows[0].visible,windows[1].visible],[2,'Azaris — Replay',true,true])
  natives[1].close()
  assert.deepEqual([windows[1].isDestroyed(),natives[1].isDestroyed(),natives[0].visible],[true,true,true])
  assert.deepEqual(started,[])
})

test('only the welcome screen\'s own top frame at its exact address can use the setup bridge',async () => {
  const {windows,handlers,started} = harness(undefined,production)
  const [picker] = windows
  const {webContents:wc} = picker
  const url = wc.mainFrame.url
  assert.equal(url,'azaris-app://picker/index.html?cloud=production')
  assert.equal(picker.options.webPreferences.preload,join(desktop,'picker/preload.cjs'))
  const call = (sender,senderFrame,mode = 'live') => handlers.get('community:check')({sender,senderFrame},mode)
  for (const [sender,frame,mode] of [
    [{...wc},wc.mainFrame], [wc,{url}], [wc,null], [wc,undefined], [undefined,wc.mainFrame], [wc,wc.mainFrame,'cloud'],
  ]) assert.throws(() => call(sender,frame,mode),/Invalid|undefined|null/)
  const frame = wc.mainFrame
  for (const other of ['azaris-app://picker/index.html',url+'#x',url+'&x','azaris-app://picker/',url.replace('picker','other'),
    'file:///picker/index.html?cloud=production','https://azaris.ai/app']) {
    frame.url = other
    assert.throws(() => call(wc,frame),/Invalid/,other)
  }
  frame.url = url
  assert.equal(await call(wc,frame),'running')
  assert.deepEqual(started,['live'])
})

test('a window nobody opened as Cloud never brings back the welcome screen',async () => {
  const {windows,app,Window,open} = harness()
  const [picker] = windows
  await open(picker,'live')
  assert.equal(picker.visible,false)
  const overlay = new Window({title:'overlay'})
  app.emit('browser-window-created',{},overlay)
  overlay.emit('closed')
  assert.equal(picker.visible,false)
  assert.equal(windows.length,3)
})

test('keeping an unsaved page calls off quitting, so Cloud and its links still work',async () => {
  const {windows,natives,open,app,cloud,quit,item} = harness()
  await open(windows[0],'live')
  const live = windows[1]
  item('Open Azaris Cloud (beta)').click()
  await tick()
  const win = cloud.show()
  live.dirty = true
  quit()
  app.emit('open-url',{preventDefault(){}},'azaris-community://signin?one')
  assert.deepEqual(cloud.links,[],'not while the app is quitting')
  await tick()
  // Cloud was in front, so it went first. The page that asked is showing, still there.
  assert.deepEqual([win.isDestroyed(),live.visible,cloud.disposals],[true,true,0])
  assert.deepEqual([cloud.asked.length,cloud.asked[0].source],[1,natives[0]])
  app.emit('open-url',{preventDefault(){}},'azaris-community://signin?two')
  assert.deepEqual(cloud.links,['azaris-community://signin?two'])
  cloud.discard = 1
  quit()
  await tick()
  assert.deepEqual([live.isDestroyed(),natives[0].isDestroyed(),cloud.disposals],[true,true,1])
})

test('the settings shortcut opens the workspace’s settings, and Cloud’s when Cloud is in front',async () => {
  const {windows,open,cloud,getMenu,item:named} = harness()
  const item = () => getMenu().find(entry => entry.label === 'Cloud').submenu.find(entry => entry.label === 'Cloud settings…')
  assert.equal(item(),undefined)
  await open(windows[0],'local')
  assert.equal(named('Settings…').accelerator,'CmdOrCtrl+,')
  named('Settings…').click()
  assert.equal(windows[1].loads.at(-1),runtime.origin(3211)+'/app/settings')
  assert.equal(windows[1].popup(runtime.origin(3211)+'/__azaris/cloud/settings'),'deny')
  await tick()
  assert.deepEqual([cloud.opened,cloud.confirmations],[[],[]])
  getMenu().find(entry => entry.label === 'Cloud').submenu[0].click()
  await tick()
  assert.equal(cloud.given.systemPreferences.name,'systemPreferences')
  assert.equal(item(),undefined)
  const win = cloud.show(), child = Object.assign(new EventEmitter(),{isDestroyed:() => false})
  cloud.opens(child)
  item().click()
  await tick()
  assert.deepEqual(cloud.opened,['app','settings'])
  named('Settings…').click()
  await tick()
  assert.deepEqual(cloud.opened,['app','settings','settings'])
  named('Use Azaris on This Computer').click()
  named('Settings…').click()
  assert.equal(cloud.opened.length,3)
  win.end()
  assert.ok(item())
  child.emit('closed')
  assert.equal(item(),undefined)
})

test('a workspace from an older release is updated once, when its owner agrees',async () => {
  const asked = []
  const old = {appVersion:'0.7.0',version:'',onDocker:(mode,action)=>asked.push(mode+' '+action)}
  let app = harness(undefined,old)
  await app.open(app.windows[0],'live')
  assert.equal(app.cloud.confirmations[0].params.message,'Update Azaris on this computer?')
  assert.deepEqual(asked,['live update'])
  assert.equal(app.windows[1].visible,true)
  app = harness(undefined,old)
  app.cloud.choice = 1
  await app.open(app.windows[0],'live')
  assert.deepEqual(asked,['live update'],'Not now leaves it alone')
  assert.equal(app.windows[1].visible,true)
  // The same or a newer one, and one from a source checkout, are left alone.
  for (const other of [{version:'0.7.0'},{version:'0.8.0'},{port:3210}]) {
    app = harness(undefined,{...old,...other})
    await app.open(app.windows[0],'live')
    assert.equal(app.cloud.confirmations.length,0)
    assert.equal(app.windows[1].visible,true)
  }
  assert.deepEqual(asked,['live update'])
  // The same version from other code is updated too, but never a newer one.
  app = harness(undefined,{...old,version:'0.7.0',changed:true})
  await app.open(app.windows[0],'live')
  assert.equal(app.cloud.confirmations[0].params.message,'Update Azaris on this computer?')
  assert.deepEqual(asked,['live update','live update'])
  app = harness(undefined,{...old,version:'0.8.0',changed:true})
  await app.open(app.windows[0],'live')
  assert.equal(app.cloud.confirmations.length,0)
})

test('closing the window puts it away on a Mac, and quits elsewhere',async () => {
  const {windows,natives,open,app,item,external,quit} = harness()
  await open(windows[0],'live')
  const win = windows[1], [native] = natives
  native.close()
  assert.deepEqual([win.visible,win.front,win.isDestroyed()],[false,true,false])
  app.emit('activate')
  assert.equal(win.visible,true)
  assert.equal(win.loads.length,1,'it comes back as it was')
  native.close()
  app.emit('second-instance',{},['app'])
  assert.equal(win.visible,true)
  native.full = true
  native.close()
  assert.equal(win.visible,true,'not before it has left the full screen')
  await tick()
  assert.equal(win.visible,false)
  item('Azaris').click()
  assert.equal(win.visible,true)
  assert.equal(windows.length,2)
  quit()
  await tick()
  assert.deepEqual([win.isDestroyed(),native.isDestroyed(),app.quits],[true,true,true])
  assert.deepEqual(external,[])
  const other = harness(undefined,{platform:'win32'})
  await other.open(other.windows[0],'live')
  other.windows[1].dirty = true
  other.natives[0].close()
  await tick()
  assert.deepEqual([other.windows[1].visible,other.cloud.disposals],[true,0],'unsaved work was kept')
  other.windows[1].dirty = false
  other.natives[0].close()
  await tick()
  assert.deepEqual([other.windows[1].isDestroyed(),other.cloud.asked.length,other.app.quits],[true,1,true])
})

test('a workspace that moved to another port keeps unsaved work until its owner lets it go',async () => {
  const {windows,open,cloud,moveTo} = harness()
  await open(windows[0],'live')
  const live = windows[1]
  live.dirty = true
  moveTo(3210)
  assert.equal((await open(windows[0],'live')).error,undefined)
  assert.deepEqual([windows.length,live.visible,cloud.asked.length],[2,true,1])
  cloud.discard = 1
  await open(windows[0],'live')
  assert.deepEqual([live.isDestroyed(),windows[2].visible,windows[2].loads[0]],[true,true,runtime.origin(3210)+'/'])
})

test('the offline demo is no workspace to go back to, and is asked first when it is in use',async () => {
  const {windows,natives,cloud,item,quit,open} = harness(() => ({ready:Promise.resolve(3214),stop(){}}))
  const [picker] = windows
  item('Open Azaris Cloud (beta)').click()
  await tick()
  cloud.show()
  item('Open Offline Demo').click()
  await tick()
  item('Use Azaris on This Computer').click()
  await tick()
  assert.equal(picker.visible,true)
  await open(picker,'live')
  const demo = windows.find(view => view.native === natives[1]), live = windows.at(-1)
  demo.dirty = live.dirty = true
  natives[0].focused = false
  natives[1].focused = true
  quit()
  await tick()
  assert.deepEqual([cloud.asked.length,cloud.asked[0].source],[1,natives[1]])
})

test('stopping the workspace leaves Cloud and unsaved work in front, and one that still runs',async () => {
  const stop = async app => {
    app.cloud.choice = 1
    app.item('Stop Azaris on This Computer…').click()
    await tick()
    await tick()
  }
  const options = {onDocker() {},stopStops:true}
  const plain = harness(undefined,options)
  await plain.open(plain.windows[0],'live')
  await stop(plain)
  assert.deepEqual([plain.windows[1].isDestroyed(),plain.windows[0].visible],[true,true])
  const dirty = harness(undefined,options)
  await dirty.open(dirty.windows[0],'live')
  dirty.windows[1].dirty = true
  await stop(dirty)
  assert.deepEqual([dirty.windows[1].visible,dirty.windows[0].visible],[true,false])
  const inCloud = harness(undefined,options)
  await inCloud.open(inCloud.windows[0],'live')
  inCloud.item('Open Azaris Cloud (beta)').click()
  await tick()
  const page = inCloud.cloud.show()
  await stop(inCloud)
  assert.deepEqual([page.visible,inCloud.windows[1].isDestroyed()],[true,true])
  const checkout = harness(undefined,{onDocker() {}})
  await checkout.open(checkout.windows[0],'live')
  await stop(checkout)
  assert.equal(checkout.windows[1].visible,true)
})

test('stopping the workspace first calls off the memory that is being set up',async () => {
  const told = []
  const app = harness(undefined,{stopStops:true,onDocker:(_mode,action) => told.push(action),
    startMemory:(_resources,_state,{signal}) => { told.push('memory'); return new Promise((_done,fail) => signal.addEventListener('abort',() => {
      told.push('called off'); fail(Object.assign(Error(),{code:'CANCELED'})) })) }})
  await app.open(app.windows[0],'live')
  assert.deepEqual(told,['memory'],'and nobody waits for it')
  assert.equal(app.windows[1].visible,true)
  app.cloud.choice = 1
  app.item('Stop Azaris on This Computer…').click()
  await tick()
  await tick()
  assert.deepEqual(told,['memory','called off','stop'])
})

test('a quit called off after the workspace closed goes to Cloud, not the welcome screen',async () => {
  const {windows,natives,open,cloud,item,quit} = harness(() => ({ready:Promise.resolve(3214),stop(){}}))
  await open(windows[0],'live')
  item('Open Azaris Cloud (beta)').click()
  await tick()
  const page = cloud.show()
  item('Use Azaris on This Computer').click()
  item('Open Offline Demo').click()
  await tick()
  windows.find(view => view.native === natives[1]).dirty = true
  natives[1].focused = false
  quit()
  await tick()
  assert.equal(windows[1].isDestroyed(),true)
  assert.equal(page.front,true)
})

test('the workspace opens where it was left, unless that screen is gone',async t => {
  const userData = mkdtempSync(join(tmpdir(),'azaris-window-'))
  t.after(() => rmSync(userData,{recursive:true}))
  const run = async options => {
    const app = harness(undefined,{userData,...options})
    await app.open(app.windows[0],'live')
    return app.natives[0]
  }
  const first = await run()
  assert.deepEqual([first.options.width,first.options.height,first.options.x,first.options.minWidth,first.options.minHeight],[1280,860,undefined,760,560])
  first.bounds = {x:200,y:90,width:1000,height:700}
  first.maximized = true
  first.emit('resize')
  first.close() // saves without waiting for the timer
  const {x,y,width,height} = (await run()).options
  assert.deepEqual([x,y,width,height],[200,90,1000,700])
  assert.equal((await run()).maximized,true)
  assert.equal((await run({displays:[{workArea:{x:5000,y:0,width:800,height:600}}]})).options.x,undefined)
})

test('a workspace may notify, copy, fill the screen and listen on its own address, and nothing else',async () => {
  const {windows,open,permissions,microphone} = harness({platform:'darwin'})
  await open(windows[0],'live')
  const {request,check} = permissions.get('persist:community-live')
  const base = runtime.origin(3212)
  const ask = (permission,requestingUrl) => {
    let answer
    request({getURL:()=>base+'/'},permission,value => { answer = value },{requestingUrl})
    assert.equal(check(null,permission,requestingUrl),answer)
    return answer
  }
  for (const permission of ['notifications','clipboard-sanitized-write','fullscreen']) {
    assert.equal(ask(permission,base+'/app/chat'),true)
    for (const other of [runtime.origin(3211)+'/','https://azaris.ai/','null','http://127.0.0.1:3212.example.org/']) {
      assert.equal(ask(permission,other),false,other)
    }
  }
  for (const permission of ['clipboard-read','geolocation','display-capture','openExternal','serial']) assert.equal(ask(permission,base+'/'),false)
  const listen = (mediaTypes,requestingUrl = base+'/app/chat') =>
    new Promise(done => request({getURL:()=>base+'/'},'media',done,{requestingUrl,mediaTypes}))
  assert.equal(microphone.asked,undefined)
  assert.equal(await listen(['audio']),true)
  assert.equal(microphone.asked,'microphone')
  assert.equal(await listen(['audio','video']),false)
  assert.equal(await listen([]),false)
  assert.equal(await listen(['audio'],'https://azaris.ai/'),false)
  assert.equal(check(null,'media',base+'/',{mediaType:'audio'}),true)
  assert.equal(check(null,'media',base+'/',{mediaType:'video'}),false)
  microphone.microphone = 'denied'
  assert.equal(await listen(['audio']),false)
  const picker = permissions.get('picker')
  assert.equal(picker.check(null,'notifications',base+'/'),false)
  assert.equal(picker.check(null,'media',base+'/',{mediaType:'audio'}),false)
  assert.equal(windows[1].options.webPreferences.spellcheck,true)
  assert.equal(windows[0].options.webPreferences.spellcheck,false)
})

test('a notification opens its chat, and the Dock counts what is waiting',async () => {
  const {windows,natives,open,call,shown,badges} = harness()
  await open(windows[0],'live')
  await open(windows[0],'local')
  const [picker,live,local] = windows
  assert.equal(call(live,'notify',{title:' Scout ',body:'Your\n\nbrief '+'x'.repeat(400),tag:'scout\nc1'}),true)
  assert.equal(shown[0].options.title,'Scout')
  assert.equal(shown[0].options.body.length,300)
  assert.match(shown[0].options.body,/^Your brief x+…$/)
  call(live,'notify',{title:'Scout',body:'Newer',tag:'scout\nc1'})
  assert.deepEqual(shown.map(note => note.visible),[false,true])
  for (const bad of [undefined,'x',{title:'Scout'},{title:' ',body:'',tag:'a'},{title:'Scout',body:'',tag:''},{title:'Scout',body:'',tag:'a'.repeat(201)},{title:1,body:'',tag:'a'}]) {
    assert.equal(call(live,'notify',bad),false)
  }
  natives[0].close()
  shown[1].emit('click')
  assert.equal(live.visible,true)
  assert.deepEqual(live.messages.at(-1),['workspace:notification-clicked','scout\nc1'])
  call(live,'badge',3)
  call(local,'badge',2)
  call(live,'badge',-1)
  call(live,'badge',NaN)
  assert.deepEqual(badges,[3,5,2,2])
  local.webContents.emit('did-start-navigation',{isMainFrame:true,isSameDocument:true})
  assert.equal(badges.length,4)
  local.webContents.emit('did-start-navigation',{isMainFrame:true,isSameDocument:false})
  assert.equal(badges.at(-1),0)
  // Not the welcome screen, a frame inside a page, or a page from elsewhere.
  assert.throws(() => call(picker,'badge',1),/Invalid/)
  assert.throws(() => call(live,'badge',1,{url:live.webContents.mainFrame.url}),/Invalid/)
  live.webContents.mainFrame.url = 'data:text/html,offline'
  assert.throws(() => call(live,'badge',1),/Invalid/)
})

test('a workspace stopped outside the app can be started again from its own window',async () => {
  const actions = []
  const {windows,natives,open,check,item,app,stopService} = harness(undefined,{onDocker:(...args)=>actions.push(args)})
  const [picker] = windows
  picker.webContents.emit('did-finish-load')
  await open(picker,'live')
  const win = windows[1], base = runtime.origin(3212)
  natives[0].close()
  stopService()
  app.emit('activate')
  assert.equal(win.visible,true)
  await tick()
  assert.equal(picker.visible,true,'the welcome screen offers to start it')
  assert.deepEqual(picker.messages.at(-1),['community:focus-mode','live'])
  assert.equal(await check(picker,'live'),'stopped')
  assert.deepEqual(actions,[],'nothing starts without a click')
  // The page is still there, with anything typed in it.
  assert.equal((await open(picker,'live')).error,undefined)
  assert.deepEqual(actions,[['live','start']])
  assert.deepEqual([windows.length,win.loads.length,win.visible,picker.visible],[2,1,true,false])
  // Reloaded meanwhile, it shows the "can't reach" page, which has its own way back.
  stopService()
  win.webContents.emit('did-fail-load',{},-102,'',base+'/app/chat/scout',true)
  assert.ok(decodeURIComponent(win.loads[1]).includes('href="'+base+'/__azaris/workspaces/live" target="_blank">Start Azaris<'))
  assert.equal(win.popup(base+'/__azaris/workspaces/live'),'deny')
  assert.equal(picker.visible,true)
  await open(picker,'live')
  assert.equal(actions.length,2)
  assert.equal(win.loads.at(-1),base+'/')
  // One that runs is only shown.
  natives[0].close()
  item('Azaris').click()
  await tick()
  assert.deepEqual([win.visible,picker.visible,win.loads.length],[true,false,3])
})

test('a workspace that stops answering says so and tries again',async () => {
  const {windows,open} = harness()
  await open(windows[0],'live')
  const win = windows[1], base = runtime.origin(3212)
  const fail = (code,url,main = true) => win.webContents.emit('did-fail-load',{},code,'',url,main)
  fail(-3,base+'/app'); fail(-102,base+'/x.js',false)
  assert.equal(win.loads.length,1)
  fail(-102,base+'/app/chat/scout')
  const page = decodeURIComponent(win.loads[1])
  assert.match(page,/^data:text\/html/)
  assert.match(page,/Can’t reach Azaris</)
  assert.ok(page.includes('href="'+base+'/app/chat/scout"'))
  assert.match(page,/15000/)
  // A spent sign-in link is never kept on the page.
  fail(-102,base+'/enter#secret')
  assert.ok(!win.loads[2].includes('secret'))
})

test('the menus match the hosted app, plus Cloud and Help',() => {
  const {getMenu,app,item} = harness()
  assert.deepEqual(Array.from(getMenu(),entry => entry.label ?? entry.role),['Azaris','editMenu','View','Cloud','Window','help'])
  assert.deepEqual([item('Azaris').accelerator,item('Settings…').accelerator],['Cmd+0','CmdOrCtrl+,'])
  const keys = getMenu().flatMap(entry => entry.submenu ?? []).map(entry => entry.accelerator).filter(Boolean)
  assert.equal(new Set(keys).size,keys.length)
  assert.deepEqual({...app.about},{applicationName:'Azaris',applicationVersion:'0.0.0',copyright:'© 2026 Azaris LLC',website:'https://azaris.ai'})
  const windowsMenu = harness(undefined,{platform:'win32'}).getMenu()
  assert.deepEqual(Array.from(windowsMenu[0].submenu,entry => entry.label ?? entry.type),['Settings…','separator','Stop Azaris on This Computer…','separator','Quit Azaris'])
})

test('Open in Browser signs the browser in to the workspace in front',async () => {
  const asked = []
  const entrance = async (mode,port,hello) => {
    const answer = await hello().catch(() => {}) // A window asks the workspace, which isn't there.
    if (!answer) return runtime.origin(port)+'/'
    asked.push([mode,port,answer.version,answer.signedIn])
    return runtime.origin(port)+'/enter#code'
  }
  const {windows,natives,open,item,call,external,cloud,stopService} = harness(() => ({ready:Promise.resolve(3214),stop(){}}),{entrance,version:'0.7.0',port:3210})
  const [picker] = windows
  item('Open in Browser').click() // It runs, but has no window.
  await tick()
  assert.deepEqual(external,['http://127.0.0.1:3210/enter#code'])
  await open(picker,'live')
  await open(picker,'local')
  const [,live,local] = windows
  asked.length = external.length = 0
  // The one people use, whichever was opened last.
  item('Open in Browser').click()
  await tick()
  await call(local,'browser')
  // From the page: it names no address, and only its own top frame may ask.
  await call(live,'browser','https://example.org/')
  // The window's own sign-in says nothing about the browser's.
  assert.deepEqual(asked,[['live',3210,'0.7.0',false],['local',3211,'0.7.0',false],['live',3210,'0.7.0',false]])
  assert.deepEqual(external,['http://127.0.0.1:3210/enter#code','http://127.0.0.1:3211/enter#code','http://127.0.0.1:3210/enter#code'])
  assert.throws(() => call(picker,'browser'),/Invalid/)
  assert.throws(() => call(live,'browser',undefined,{url:live.webContents.mainFrame.url}),/Invalid/)
  // Replay has no sign-in.
  await open(picker,'replay')
  await call(windows[3],'browser')
  assert.equal(external.at(-1),'http://127.0.0.1:3214/')
  natives[0].focused = false
  item('Open in Browser').click() // The demo has the keyboard.
  await tick()
  assert.equal(external.at(-1),'http://127.0.0.1:3214/')
  // In front, Cloud is what opens, on the page it shows.
  natives[1].close()
  item('Open Azaris Cloud (beta)').click()
  await tick()
  cloud.show()
  cloud.path = '/login'
  item('Open in Browser').click()
  cloud.path = '/app/files'
  item('Open in Browser').click()
  assert.deepEqual(external.splice(5),[beta+'/app',beta+'/app/files'])
  // One that stopped is offered again, not opened.
  stopService()
  await call(live,'browser')
  await tick()
  assert.equal(external.length,5)
  assert.equal(picker.visible,true)
})

test('the workspace bridge exists only on the workspace’s own address',() => {
  const load = (origin,argv) => {
    const exposed = {}, sent = []
    const ipcRenderer = Object.assign(new EventEmitter(),{invoke:(...args) => { sent.push(args) }})
    runInNewContext(read('workspace-preload.cjs'),{location:{origin},process:{argv},
      require:() => ({ipcRenderer,contextBridge:{exposeInMainWorld:(name,value) => { exposed[name] = value }}})})
    return {bridge:exposed.azarisDesktop,sent,ipcRenderer}
  }
  const base = runtime.origin(3212), argv = ['x','--azaris-workspace='+base]
  assert.equal(load('null',argv).bridge,undefined)
  assert.equal(load('https://example.org',argv).bridge,undefined)
  assert.equal(load(base,['x']).bridge,undefined)
  const {bridge,sent,ipcRenderer} = load(base,argv)
  const heard = []
  const off = bridge.notifications.onClick(tag => heard.push(tag))
  ipcRenderer.emit('workspace:notification-clicked',{sender:'hidden'},'scout')
  off()
  ipcRenderer.emit('workspace:notification-clicked',{},'again')
  assert.deepEqual(heard,['scout'])
  bridge.notifications.setBadge(2)
  bridge.openInBrowser('https://example.org/')
  assert.deepEqual(sent,[['workspace:badge',2],['workspace:browser']])
  // This Mac's controls are there only when the app says so.
  assert.equal(bridge.mac,undefined)
  const withMac = load(base,[...argv,'--azaris-mac'])
  withMac.bridge.mac.update({screen:true})
  withMac.bridge.mac.setAutoSend('a1','Atlas',true)
  assert.deepEqual(withMac.sent,[['workspace:mac','update',{screen:true}],['workspace:mac','setAutoSend','a1','Atlas',true]])
})

test('Cloud takes the place of the workspace and gives it back, in one window',async () => {
  const {windows,natives,open,cloud,item,app,shown,call} = harness()
  const [picker] = windows
  await open(picker,'live')
  const live = windows[1], [native] = natives
  assert.equal(item('Use Azaris on This Computer'),undefined)
  item('Open Azaris Cloud (beta)').click()
  await tick()
  const win = cloud.show()
  assert.deepEqual([natives.length,native.title,live.visible,win.visible],[1,'Azaris Cloud',false,true])
  assert.notEqual(win.options.webPreferences.session,live.options.webPreferences.session)
  // The app's own shortcut, the Dock and a second start bring back what was there.
  for (const back of [() => item('Azaris').click(),() => app.emit('activate'),() => app.emit('second-instance',{},['app'])]) {
    native.hide()
    back()
    assert.deepEqual([live.visible,win.visible],[false,true])
  }
  item('Use Azaris on This Computer').click()
  assert.deepEqual([native.title,live.visible,win.visible,live.loads.length],['Azaris',true,false,1])
  assert.equal(item('Use Azaris on This Computer'),undefined)
  // A local notification opens the workspace over Cloud.
  cloud.show()
  call(live,'notify',{title:'Scout',body:'Done',tag:'scout'})
  shown[0].emit('click')
  assert.deepEqual([live.visible,win.visible],[true,false])
  // Its sign-in was cleared, so there is nothing left to show.
  cloud.show()
  win.end()
  await tick()
  assert.deepEqual([live.visible,picker.visible],[true,false])
  assert.equal(item('Use Azaris on This Computer'),undefined)
})

test('closing the window on a sign-in nobody finished goes back to the workspace, later',async () => {
  const {windows,natives,open,cloud,item} = harness()
  await open(windows[0],'live')
  const live = windows[1], [native] = natives
  item('Open Azaris Cloud (beta)').click()
  await tick()
  const close = path => {
    const win = cloud.show()
    cloud.path = path
    native.close()
    assert.equal(native.visible,false)
    return win
  }
  close('/login')
  assert.equal(live.front,true)
  assert.equal(close('/app').front,true)
  cloud.busy = true // Their browser has the sign-in page.
  assert.equal(close('/login').front,true)
})

test('elsewhere, closing the window quits the app, whatever is in front',async () => {
  for (const inCloud of [true,false]) {
    const {windows,natives,open,cloud,app,item} = harness(undefined,{platform:'linux'})
    await open(windows[0],'live')
    item('Open Azaris Cloud (beta)').click()
    await tick()
    const win = cloud.show()
    cloud.path = '/app'
    if (!inCloud) item('Use Azaris on This Computer').click()
    assert.equal(app.quits,undefined)
    natives[0].close()
    await tick()
    assert.deepEqual([app.quits,win.isDestroyed(),windows[1].isDestroyed(),cloud.disposals],[true,true,true,1])
  }
})

test('the welcome screen gives way to Cloud and comes back when Cloud is gone',async () => {
  const {windows,natives,cloud} = harness()
  const [picker] = windows
  await tick()
  assert.equal(picker.visible,true)
  picker.popup(pickerLink(picker,'signin'))
  await tick()
  const win = cloud.show()
  assert.deepEqual([picker.visible,win.visible,natives.length],[false,true,1])
  win.end()
  assert.equal(picker.visible,true)
})

test('the upgrade screen can read the price and open Cloud, and only for someone new to it',async () => {
  const {windows,open,cloud,call,requests,cookies} = harness(undefined,production)
  await open(windows[0],'live')
  const live = windows[1], ask = (name,arg) => call(live,'cloud',name,undefined,arg)
  assert.equal(await ask('known'),false)
  assert.deepEqual(cloud.origins,[]) // Looking starts no Cloud session.
  assert.deepEqual({...await ask('offer')},{price:'$97',period:'month',trialDays:3})
  assert.deepEqual(requests,[['https://azaris.ai/api/stripe/plans','omit']])
  for (const intent of [undefined,'app','import','settings','upgrade','https://example.org']) await ask('open',intent)
  assert.equal(await ask('other'),null)
  assert.deepEqual(cloud.opened,[])
  // The screen said what Cloud is, so there is no second question.
  await ask('open','signup')
  assert.deepEqual([cloud.opened,cloud.confirmations.length],[['signup'],0])
  assert.equal(await ask('known'),false) // Only looked at the sign-up page.
  cloud.busy = true // Signing in in the browser, or paying.
  assert.equal(await ask('known'),true)
  cloud.busy = false
  cookies.push('sb-abc-auth-token')
  assert.equal(await ask('known'),true)
  assert.throws(() => call(live,'cloud','open',{url:'https://example.org/'},'signup'),/Invalid workspace request/)
})
