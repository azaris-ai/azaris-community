// Runs the app's real main process in this Node process with fake Electron, and
// prints what it did to the Mac. no-opt-in.test.cjs starts it. Everything that
// could write, start a program or reach a network is replaced before any of the
// app's own files load.
'use strict'
const {EventEmitter} = require('node:events')
const Module = require('node:module')
const {join} = require('node:path')
const {fakeWindows} = require('./fake-window.cjs')

const [desktop, folder, build, platform, scenario] = process.argv.slice(2)
const did = [], loaded = [], workspace = []
const names = {
  fs:['appendFile','appendFileSync','chmodSync','copyFileSync','cpSync','createWriteStream','mkdir','mkdirSync','mkdtempSync','openSync','rename','renameSync',
    'rm','rmSync','symlinkSync','unlink','unlinkSync','writeFile','writeFileSync','writeSync'],
  child_process:['exec','execFile','execFileSync','execSync','fork','spawn','spawnSync'],
  net:['connect','createConnection','createServer'], tls:['connect','createServer'], dgram:['createSocket'], dns:['lookup','resolve'],
  http:['createServer','get','request'], https:['createServer','get','request'], http2:['connect','createServer'],
}
for (const [id,calls] of Object.entries(names)) {
  const real = require(id)
  for (const name of calls) real[name] = (...args) => { did.push(id+'.'+name+' '+String(args[0])); throw Error('not allowed here') }
}
const promises = require('node:fs').promises
for (const name of ['appendFile','mkdir','open','rename','rm','unlink','writeFile']) promises[name] = async file => { did.push('fs.promises.'+name+' '+file); throw Error('not allowed here') }
globalThis.fetch = async url => { did.push('fetch '+url); throw Error('not allowed here') }
globalThis.WebSocket = class { constructor(url) { did.push('WebSocket '+url) } }

const mac = join(desktop,'dist/mac/main.js')
const exists = require('node:fs').existsSync
// As in a packaged Mac app, on a Mac where nobody set up hosting.
require('node:fs').existsSync = path => path === mac || (!String(path).startsWith('/Library/') && exists(path))

Object.defineProperty(process,'platform',{value:platform})
Object.defineProperty(process,'arch',{value:'arm64'})
process.resourcesPath = join(folder,'resources')
process.argv = [process.execPath]

const {natives, views:windows, BaseWindow, View} = fakeWindows()
const handlers = new Map()
const native = name => (...args) => { did.push(name+' '+args.map(arg => typeof arg === 'string' ? arg : JSON.stringify(arg)).join(' ')) }
const session = Object.assign(new EventEmitter(),{
  getUserAgent:() => 'Chrome/152', setUserAgent() {}, setPermissionRequestHandler() {}, setPermissionCheckHandler() {}, setDevicePermissionHandler() {},
  setDisplayMediaRequestHandler() {}, webRequest:{onBeforeRequest() {}}, protocol:{isProtocolHandled:() => false,handle() {}},
  fetch:async url => {
    // The workspace on this computer is asked who is signed in. Anything else counts.
    if (url === 'http://127.0.0.1:3212/api/hello') { workspace.push(url); return {ok:true,json:async () => ({version:'1.2.3',signedIn:true})} }
    did.push('session.fetch '+url);
    return {ok:scenario !== 'signed-out',json:async () => ({id:'u1'})}
  },
})
class Page extends View {
  constructor(options) {
    super(options)
    const frame = {url:''}
    Object.assign(this.webContents,{mainFrame:frame,getURL:() => frame.url,send() {},setWindowOpenHandler() {},getUserAgent:() => 'Electron',setUserAgent() {},
      
      // As the site does it: anyone not signed in ends up at its sign-in page.
      loadURL:async url => { frame.url = scenario === 'signed-out' ? url.replace(/\/app$/,'/login') : url }})
  }
}
function quit() {
  let off = false
  app.emit('before-quit',{preventDefault:() => { off = true }})
  if (!off) app.emit('will-quit')
}
let menu
const app = Object.assign(new EventEmitter(),{
  isPackaged:true, name:'', setName(name) { this.name = name }, getVersion:() => '1.2.3', getPath:() => folder, isReady:() => true, quit, exit() {},
  isDefaultProtocolClient:() => true, requestSingleInstanceLock:() => true, whenReady:() => ({then:fn => fn()}), isInApplicationsFolder:() => true,
  setAppUserModelId() {}, setAsDefaultProtocolClient:native('setAsDefaultProtocolClient'), setLoginItemSettings:native('setLoginItemSettings'),
  getLoginItemSettings:() => { native('getLoginItemSettings')(); return {} },
  setBadgeCount:count => { if (count) native('setBadgeCount')(count) }, // Clearing one that isn't there shows nothing.
})
class Notification { constructor(options) { native('notification')(options) } static isSupported() { return true } }
const electron = {
  app, BaseWindow, WebContentsView:Page, Notification, session:{fromPartition:() => session}, protocol:{registerSchemesAsPrivileged() {}}, screen:{getAllDisplays:() => []},
  ipcMain:Object.assign(new EventEmitter(),{handle:(name,fn) => handlers.set(name,fn),removeHandler:name => handlers.delete(name)}),
  dialog:{showMessageBox:async (...args) => { native('dialog')(args.at(-1).message); return {response:1} },showMessageBoxSync:() => 0,showErrorBox:native('error box'),showOpenDialog:native('open dialog')},
  shell:{openExternal:native('openExternal'),openPath:native('openPath')}, safeStorage:new Proxy({},{get:(_t,name) => native('safeStorage.'+String(name))}),
  systemPreferences:new Proxy({},{get:(_t,name) => native('systemPreferences.'+String(name))}), powerMonitor:new Proxy({},{get:(_t,name) => native('powerMonitor.'+String(name))}),
  globalShortcut:new Proxy({},{get:(_t,name) => native('globalShortcut.'+String(name))}), desktopCapturer:{getSources:native('desktopCapturer')},
  crashReporter:{start:native('crashReporter')}, Menu:{buildFromTemplate:template => template,setApplicationMenu:value => { menu = value }},
}
const load = Module._load
Module._load = function (id, parent, ...rest) {
  if (id === 'electron') return electron
  const file = id.startsWith('.') || id.startsWith('/') ? Module._resolveFilename(id,parent).replace(desktop,'') : id
  if (/mac-access/.test(file) === false && /mac|sentry|electron-updater/.test(file)) { loaded.push(file); throw Error('not allowed here') }
  const value = load.call(this,id,parent,...rest)
  if (file === '/package.json') return {...value,azarisOfficialRelease:build === 'official',azarisCloudTarget:'production'}
  // The one thing local use may do: look for the workspace on this computer.
  if (file === '/runtime.cjs') return {...value,findRunning:async () => null,locate:async mode => ({port:value.ports[mode]}),versionOf:async () => '1.2.3',computerMissing:async () => false,startMemory:async () => false}
  return value
}
const resolve = Module._resolveFilename
Module._resolveFilename = (id,...rest) => id === mac ? mac : resolve.call(Module,id,...rest)

const timers = []
globalThis.setTimeout = (fn,ms) => { timers.push(ms); return {unref() {}} }
globalThis.setInterval = (fn,ms) => { timers.push(ms); return {unref() {}} }
const flush = async () => { for (let i = 0; i < 20; i++) await new Promise(setImmediate) }

async function run() {
  require(join(desktop,'main.cjs'))
  await flush()
  const [picker] = windows
  await handlers.get('community:open')({sender:picker.webContents,senderFrame:picker.webContents.mainFrame},'live')
  await flush()
  let keys = null, answers = []
  if (scenario !== 'local') {
    menu.find(item => item.label === 'Cloud').submenu[0].click()
    await flush()
    const wc = windows.find(win => win.place === 'cloud').webContents
    const event = {sender:wc,senderFrame:wc.mainFrame}
    electron.ipcMain.emit('web-bridge:groups',event)
    keys = event.returnValue ?? null
    for (const name of ['web-offer:get','web-offer:accept']) if (handlers.has(name)) answers.push(await handlers.get(name)(event))
  }
  app.emit('activate')
  app.emit('second-instance',{},['azaris'])
  await flush()
  for (const win of natives) win.close()
  quit()
  await flush()
  const channels = [...handlers.keys()]
  process.stdout.write(JSON.stringify({did,loaded,workspace,keys,answers,channels,timers,windows:windows.map(win => win.place)}))
}
void run()
