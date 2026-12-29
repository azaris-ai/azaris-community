// Exercise the actual main-process handlers with no Electron, network or credentials.
const {test} = require('node:test')
const assert = require('node:assert/strict')
const {createHash} = require('node:crypto')
const {EventEmitter} = require('node:events')
const {createCloud} = require('../cloud.cjs')
const {waits} = require('../page-closing.cjs')
const {raise} = require('../one-window.cjs')
const {stampedIdentity} = require('../identity.cjs')

const community = stampedIdentity('linux'), official = stampedIdentity('darwin',{azarisOfficialRelease:true})
const beta = 'https://beta.azaris.ai'
const prod = 'https://azaris.ai'
const google = 'https://project.supabase.co/auth/v1/authorize?provider=google&redirect_to=https://example.org'
const tick = () => new Promise(resolve => setImmediate(resolve))
const stateOf = url => new URL(url).searchParams.get('s')
function link(state) {
  return 'azaris-community://signin?token_hash=example_token-123&type=magiclink&s='+state+'&email=test%2Bqa%40example.org'
}
function prevented(emitter,event,details = {}) {
  let blocked = false
  emitter.emit(event,{...details,preventDefault:() => { blocked = true }},details.url)
  return blocked
}

// Run with another platform's rules for the length of one test.
function onPlatform(t,platform) {
  const real = Object.getOwnPropertyDescriptor(process,'platform')
  Object.defineProperty(process,'platform',{...real,value:platform})
  t.after(() => Object.defineProperty(process,'platform',real))
}

function setup(origin = beta,app = {},identity = community,options = {}) {
  app.focus ??= () => {}
  app.getVersion ??= () => '1.2.3'
  app.isDefaultProtocolClient ??= () => true
  const partitions = [], windows = [], browser = [], errors = [], prompts = [], clears = [], opened = [], asked = [], kept = []
  const mac = {status:'granted',answer:true}
  const s = Object.assign(new EventEmitter(),{
    getUserAgent:() => 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Azaris/1.2.3 Chrome/152.0.0.0 Electron/44.0.0 Safari/537.36',
    setUserAgent(value) { this.agent = value },
    setPermissionCheckHandler(fn) { this.check = fn },
    setPermissionRequestHandler(fn) { this.request = fn },
    setDevicePermissionHandler(fn) { this.device = fn },
    setDisplayMediaRequestHandler(fn) { this.display = fn },
    webRequest:{onBeforeRequest(fn) { s.filter = fn }},
    async clearData() { clears.push('data') },
    async clearAuthCache() { clears.push('auth') },
  })
  // Both Cloud's page in the app's window and a window that Cloud opens itself.
  class Window extends EventEmitter {
    constructor(options) {
      super()
      this.options = options
      this.loads = []
      this.webContents = Object.assign(new EventEmitter(),{
        getURL:() => this.loads.at(-1), mainFrame:{}, sent:[],
        send(...args) { this.sent.push(args) }, reload:() => { this.reloads = (this.reloads ?? 0)+1 },
        setWindowOpenHandler:fn => { this.ask = fn; this.popup = (url,referrer) => fn({url,referrer}).action },
      })
      windows.push(this)
    }
    // What Electron does with an allowed window.open: same session, our options.
    openChild(url) {
      const answer = this.ask({url})
      if (answer.action !== 'allow') return
      const child = new Window(answer.overrideBrowserWindowOptions)
      if (url) child.loads.push(url)
      this.webContents.emit('did-create-window',child)
      return child
    }
    async loadURL(url) {
      this.loads.push(url)
      if (this.fail && !url.startsWith('data:')) {
        const {code,errno} = this.fail
        if (errno) this.webContents.emit('did-fail-load',{},errno,code,url,true)
        throw Object.assign(Error('Could not load '+url),{code,errno})
      }
    }
    isDestroyed() { return !!this.closed }
    destroy() { this.closed = true; this.emit('closed') }
    isMinimized() { return !!this.minimized }
    restore() { this.minimized = false }
    show() { this.visible = true }
    isVisible() { return !!this.visible }
    focus() { this.focused = true }
    close() {
      if (this.dirty && !prevented(this.webContents,'will-prevent-unload')) return
      this.closed = true
      this.emit('closed')
    }
    blocked(url,event = 'will-navigate',details = {}) {
      return prevented(this.webContents,event,{url,isMainFrame:true,...details})
    }
  }
  const dialog = {
    async showMessageBox(options) { prompts.push(options); return {response:this.confirm ?? 0} },
    showMessageBoxSync(_win,options) { prompts.push(options); return this.discard ?? 0 },
    showErrorBox(...args) { errors.push(args) },
  }
  const shell = {async openExternal(url) { browser.push(url) }}
  const session = {fromPartition(name,options) { partitions.push({name,options}); return s }}
  const systemPreferences = {
    getMediaAccessStatus:type => { asked.push('status '+type); return mac.status },
    askForMediaAccess:async type => { asked.push('ask '+type); return mac.answer },
  }
  const cloud = createCloud({app,origin,identity,session,dialog,shell,systemPreferences,
    createPage:options => new Window(options), present:raise,
    opened:win => opened.push(win),kept:() => kept.push(1),
    // A Cloud from before codes, unless a test brings its own.
    request:async () => ({status:404}),...options})
  const permission = (name,details) => new Promise(done => s.request(windows[0].webContents,name,done,details))
  function canceled(url,resourceType = 'mainFrame',webContents = windows.at(-1)?.webContents) {
    let result
    s.filter({url,resourceType,webContents},({cancel}) => { result = cancel })
    return result
  }
  return {cloud,partitions,windows,browser,errors,prompts,clears,s,dialog,shell,canceled,opened,mac,asked,permission,kept}
}

test('only literal configured origins and fixed intents can start a session',async () => {
  for (const origin of [undefined,null,prod+'/',prod+':443',prod+'?q',prod+'.evil',new URL(prod),
    'https://user@azaris.ai','http://azaris.ai','http://localhost:3210','https://www.azaris.ai']) {
    assert.throws(() => createCloud({origin}),/Invalid/)
  }
  for (const [origin,suffix] of [[beta,'beta'],[prod,'prod']]) {
    const {cloud,partitions,windows,browser} = setup(origin)
    assert.equal(cloud.handleLink(link('unsolicited')),false)
    for (const intent of [undefined,'constructor','__proto__','/app','upgrade?data=secret',origin,{intent:'app'}]) {
      assert.equal(await cloud.open(intent),false)
    }
    assert.deepEqual([partitions,windows,browser],[[],[],[]])
    assert.equal(await cloud.open('signin'),true)
    const [win] = windows
    win.minimized = true
    win.focused = false
    for (const intent of ['signup','upgrade','app','signin']) assert.equal(await cloud.open(intent),true)
    assert.equal(windows.length,1)
    assert.deepEqual(partitions,[{name:'persist:community-cloud-'+suffix,options:undefined}])
    // Coming back to Cloud leaves the page as it was.
    assert.deepEqual(win.loads,['/app','/signup','/app/settings#plan'].map(path => origin+path))
    assert.equal(win.minimized,false)
    assert.ok(win.visible && win.focused)
    assert.deepEqual(browser,[])
  }
})

test('a Cloud window has no preload, Node, webviews or devices, and cannot reach this computer or its network',async () => {
  const {cloud,windows,s,canceled} = setup()
  await cloud.open('app')
  const [win] = windows
  const prefs = win.options.webPreferences
  assert.equal(win.options.title,'Azaris Cloud')
  assert.equal(prefs.session,s)
  assert.equal(prefs.preload,undefined)
  for (const key of ['sandbox','contextIsolation','webSecurity','spellcheck']) assert.equal(prefs[key],true)
  for (const key of ['nodeIntegration','devTools','webviewTag']) assert.equal(prefs[key],false)
  assert.equal(s.device(),false)
  let display
  s.display({},value => { display = value })
  assert.deepEqual(display,{})
  assert.ok(prevented(win.webContents,'will-attach-webview'))
  for (const url of ['http://127.0.0.1:3210','ws://localhost:3211','https://localhost','wss://[::1]:3212','https://192.168.1.2',
    'file:///tmp/workspace','azaris-app://picker/index.html','https://user:pass@example.org']) {
    for (const type of ['xhr','webSocket','subFrame','image','script']) assert.equal(canceled(url,type),true,url)
    assert.ok(win.blocked(url,'will-frame-navigate',{isMainFrame:false}))
    assert.ok(win.blocked(url,'will-redirect',{isMainFrame:false}))
  }
  // Live view, voice, terminals and previews use hosts that aren't known here.
  for (const url of [beta,prod,'https://js.stripe.com/v3','https://challenges.cloudflare.com','wss://project.supabase.co/realtime',
    'wss://browser.example.net/view','https://preview.example.dev/','blob:'+beta+'/id','data:image/png;base64,AA']) {
    for (const type of ['xhr','webSocket','subFrame','image']) assert.equal(canceled(url,type),false,url)
  }
  assert.equal(win.blocked('https://preview.example.dev','will-frame-navigate',{isMainFrame:false}),false)
})

test('only Cloud and Stripe checkout or portal fill a window, and web links open in the browser',async () => {
  const {cloud,windows,browser,canceled} = setup()
  await cloud.open('upgrade')
  const [win] = windows
  const allowed = [beta+'/login','https://checkout.stripe.com/c/pay/cs_test','https://billing.stripe.com/p/session',beta+'/app']
  const external = [prod+'/app','http://beta.azaris.ai/',beta+':444/','https://checkout.stripe.com.evil/','https://stripe.com/',
    'https://js.stripe.com/','https://billing.stripe.com:8443/','https://auth.azaris.ai/','https://evil.test/',
    'https://accounts.google.com.evil/','http://192.168.1.2/',google.replace('google','github'),'mailto:a@b.test',
    // Connecting Gmail, which returns to the integration and not to a sign-in.
    'https://accounts.google.com/o/oauth2/v2/auth?redirect_uri=https%3A%2F%2Fconnect.example.org%2Fcallback']
  const denied = ['https://user@beta.azaris.ai','https://checkout.stripe.com@evil.test','http://localhost:3211','http://127.0.0.1:3212/',
    'https://[::1]/','http://2130706433/','blob:'+beta+'/thing','file:///tmp/test','data:text/html,x','javascript:void(0)','about:blank',
    'azaris-app://picker/index.html',link('x'),'tel:123','ssh://host','x-apple.systempreferences:','invalid']
  for (const url of allowed) {
    for (const event of ['will-navigate','will-redirect']) assert.equal(win.blocked(url,event),false,url)
    assert.equal(canceled(url),false,url)
    assert.equal(win.popup(url),'allow',url)
  }
  assert.deepEqual(browser,[])
  for (const url of external) {
    for (const event of ['will-navigate','will-redirect']) assert.ok(win.blocked(url,event),url)
    assert.equal(win.popup(url),'deny')
    assert.equal(canceled(url),true,url)
    assert.deepEqual(browser.splice(0),[url,url,url])
  }
  for (const url of denied) {
    for (const event of ['will-navigate','will-redirect']) assert.ok(win.blocked(url,event),url)
    assert.equal(win.popup(url),'deny',url)
    assert.equal(canceled(url),true,url)
  }
  assert.deepEqual(browser,[])
  assert.deepEqual(win.loads,[beta+'/app/settings#plan'])
})

test('OAuth only launches a fixed system URL, and only the latest handoff works once',async () => {
  const {cloud,windows,browser} = setup()
  await cloud.open('signin')
  const [win] = windows
  assert.ok(win.blocked(google))
  await tick()
  assert.ok(win.blocked('https://appleid.apple.com/auth/authorize','will-redirect'))
  await tick()
  assert.equal(win.popup('https://accounts.google.com/signin?secret=foo'),'deny')
  await tick()
  assert.ok(win.blocked('https://auth.azaris.ai/auth/v1/authorize?provider=apple'))
  await tick()
  assert.equal(browser.length,4)
  for (const url of browser) assert.match(url,/^https:\/\/beta\.azaris\.ai\/desktop\/signin\?s=community_[A-Za-z0-9_-]{32}$/)
  assert.equal(new Set(browser).size,4)
  for (const url of browser.slice(0,-1)) assert.equal(cloud.handleLink(link(stateOf(url))),false)
  const latest = link(stateOf(browser.at(-1)))
  assert.equal(cloud.handleLink(latest),true)
  assert.equal(cloud.handleLink(latest),false)
  assert.deepEqual(win.loads,[beta+'/app',beta+'/api/auth/callback?token_hash=example_token-123&type=magiclink&email=test%2Bqa%40example.org'])
  assert.equal(windows.length,1)
})

// A Cloud that trades codes. exchanged is what it was sent, answers what it says next.
function codes() {
  const exchanged = [], answers = []
  const ok = {status:200,json:async () => ({token_hash:'example_token-123',type:'magiclink',email:'test+qa@example.org'})}
  return {exchanged,answers,ok,request:async (url,options) => {
    const body = JSON.parse(options.body)
    assert.equal(options.credentials,'omit')
    assert.equal(options.redirect,'error')
    if (!Object.keys(body).length) return {status:400}
    exchanged.push({url,body})
    return answers.shift() ?? ok
  }}
}
const codeLink = (state,code = 'pay.sig') => 'azaris-community://signin?code='+code+'&s='+state+'&email=test%40example.org'

test('the browser hands back a code only this app can use, and a token link is refused',async () => {
  const server = codes()
  const {cloud,windows,browser} = setup(beta,{},community,{request:server.request})
  await cloud.open('signin')
  const [win] = windows
  win.blocked(google)
  await tick()
  const state = stateOf(browser[0])
  assert.match(state,/^community_[A-Za-z0-9_-]{43}$/)
  // The way back to the old link, for a page or program that wants the token.
  assert.equal(cloud.handleLink(link(state)),false)
  for (const bad of [codeLink('community_'+'x'.repeat(43)),codeLink(state,''),codeLink(state,'x'.repeat(4097)),codeLink(state)+'&code=2',
    codeLink(state)+'&next=x',codeLink(state)+'#x',codeLink(state).replace('community','desktop')]) assert.equal(cloud.handleLink(bad),false,bad.slice(0,80))
  assert.deepEqual(server.exchanged,[])
  // The same link opened twice: one sign-in.
  assert.equal(cloud.handleLink(codeLink(state)),true)
  assert.equal(cloud.handleLink(codeLink(state)),true)
  await tick()
  assert.deepEqual(win.loads,[beta+'/app',beta+'/api/auth/callback?token_hash=example_token-123&type=magiclink&email=test%2Bqa%40example.org'])
  const {url,body} = server.exchanged[0]
  assert.equal(url,beta+'/api/device-link/exchange')
  assert.equal(body.code,'pay.sig')
  assert.equal('community_'+createHash('sha256').update(body.code_verifier).digest('base64url'),state)
  assert.ok(!browser[0].includes(body.code_verifier))
  assert.equal(cloud.handleLink(codeLink(state)),false)
})

test('the official Mac app asks for a code under its own prefix',async () => {
  const {cloud,windows,browser} = setup(prod,{},official,{request:codes().request})
  await cloud.open('app')
  windows[0].blocked(google)
  await tick()
  assert.match(stateOf(browser[0]),/^p1_[A-Za-z0-9_-]{43}$/)
})

test('a refused or unanswered code keeps the sign-in waiting, so the link works again',async () => {
  const server = codes()
  const {cloud,windows,browser,errors} = setup(beta,{},community,{request:server.request})
  await cloud.open('app')
  windows[0].blocked(google)
  await tick()
  const url = codeLink(stateOf(browser[0]))
  for (const [answer,said] of [[{status:400},/continue signing in/],[{status:429},/finish signing in/],[{status:503},/finish signing in/],
    [{status:200,json:async () => null},/finish/],[{status:200,json:async () => { throw Error('html') }},/finish/],
    [{status:200,json:async () => ({token_hash:'a b',type:'magiclink',email:'a@b.co'})},/finish/],
    [{status:200,json:async () => ({token_hash:'example_token-123',type:'recovery',email:'a@b.co'})},/finish/]]) {
    server.answers.push(answer)
    assert.equal(cloud.handleLink(url),true)
    await tick()
    assert.match(errors.at(-1)[0],said)
    assert.equal(windows[0].loads.length,1)
  }
  assert.doesNotMatch(JSON.stringify(errors),/https:|pay\.sig|community_/)
  cloud.handleLink(url)
  await tick()
  assert.equal(windows[0].loads.length,2)
})

test('only Cloud itself can say it has no codes, and closing meanwhile opens nothing',async () => {
  for (const [answer,size] of [[401,32],[404,32],[405,32],[200,43],[302,43],[400,43],[403,43],[429,43],[500,43],[null,43]]) {
    const {cloud,windows,browser} = setup(beta,{},community,{request:async () => { if (!answer) throw Error('reset'); return {status:answer} }})
    await cloud.open('app')
    windows[0].blocked(google)
    await tick()
    assert.equal(stateOf(browser[0]).length,'community_'.length+size,String(answer))
  }
  let answer
  const {cloud,windows,browser} = setup(beta,{},community,{request:() => new Promise(resolve => { answer = resolve })})
  await cloud.open('app')
  windows[0].blocked(google)
  assert.equal(cloud.handleLink('azaris-community://signin?code=x'),false) // nothing to match yet
  windows[0].close()
  answer({status:400})
  await tick()
  assert.deepEqual(browser,[])
})

test('subframes and checkout cannot initiate browser handoffs',async () => {
  const {cloud,windows,browser} = setup()
  await cloud.open('app')
  const [win] = windows
  win.blocked(google,'will-redirect',{isMainFrame:false})
  win.blocked(google,'will-navigate',{initiator:{}})
  win.popup(google,{url:'https://js.stripe.com'})
  win.webContents.getURL = () => 'https://checkout.stripe.com/c/pay'
  win.blocked(google)
  await tick()
  win.popup(google)
  assert.equal(win.popup('https://checkout.stripe.com/c/pay/2'),'deny')
  assert.deepEqual(browser,[])
})

test('malformed, ambiguous or redirected handoffs cannot consume the pending state',async () => {
  const {cloud,windows,browser} = setup(prod)
  await cloud.open('app')
  windows[0].blocked(google)
  await tick()
  const state = stateOf(browser[0])
  const raw = link(state)
  const invalid = [null,{},raw+'#',raw+'#x',raw+'&redirect=https://evil.test',raw+'&s='+state,raw+'&type=magiclink',
    raw.replace('azaris-community','azaris-desktop'),raw.replace('signin','other/signin'),raw.replace('signin','user@signin'),
    raw.replace('signin','signin:443'),raw.replace('signin','signin/.'),raw.replace('signin','signin/../'),
    raw.replace('signin','signin/'),raw.replace('signin','signin/next'),raw.replace(state,state+'x'),
    raw.replace('magiclink','recovery'),raw.replace('example_token-123','short'),raw.replace('example_token-123','x'.repeat(257)),
    raw.replace('example_token-123','valid123%26x'),raw.split('&email=')[0],raw.replace('%40',''),raw+'%0A',
    raw+'x'.repeat(255),raw+'x'.repeat(2048)]
  for (const url of invalid) assert.equal(cloud.handleLink(url),false)
  assert.deepEqual(windows[0].loads,[prod+'/app'])
  assert.equal(cloud.handleLink(raw),true)
  assert.ok(windows[0].loads[1].startsWith(prod+'/api/auth/callback?'))
})

test('the handoff expires at ten minutes and is shared only by its initiating app and window',async t => {
  let now = 100
  t.mock.method(Date,'now',() => now)
  const app = {}
  const first = setup(prod,app), second = setup(beta,app)
  await first.cloud.open('app')
  await second.cloud.open('app')
  first.windows[0].blocked(google)
  await tick()
  second.windows[0].blocked(google)
  await tick()
  const old = link(stateOf(first.browser[0]))
  const latest = link(stateOf(second.browser[0]))
  assert.equal(first.cloud.handleLink(old),false)
  assert.equal(first.cloud.handleLink(latest),false)
  first.cloud.dispose()
  now += 600_000
  assert.equal(second.cloud.handleLink(latest),false)
  assert.equal(second.errors.length,1)
  second.windows[0].blocked(google)
  await tick()
  now += 599_999
  assert.equal(second.cloud.handleLink(link(stateOf(second.browser[1]))),true)
})

test('failed browser launches invalidate only that attempt and never display secrets',async () => {
  const {cloud,windows,browser,errors,shell} = setup()
  await cloud.open('app')
  let reject
  shell.openExternal = url => {
    browser.push(url)
    return new Promise((_resolve,fail) => { reject = () => fail(Error(url)) })
  }
  windows[0].blocked(google)
  await tick()
  reject()
  await tick()
  assert.equal(errors.length,1)
  assert.equal(cloud.handleLink(link(stateOf(browser[0]))),false)
  windows[0].blocked(google)
  await tick()
  const previous = reject
  windows[0].blocked(google)
  await tick()
  previous()
  await tick()
  assert.equal(errors.length,1)
  assert.equal(cloud.handleLink(link(stateOf(browser[2]))),true)
  reject()
  await tick()
  assert.equal(errors.length,1)
  assert.doesNotMatch(JSON.stringify(errors),/community_|https:|token_hash/)
})

test('load failures give safe messages and cannot replay an accepted callback',async () => {
  const {cloud,windows,browser,errors} = setup()
  await cloud.open('app')
  const [win] = windows
  win.fail = {code:'ERR_FAILED'}
  assert.equal(await cloud.open('signup'),false)
  win.blocked(google)
  await tick()
  const raw = link(stateOf(browser[0]))
  assert.equal(cloud.handleLink(raw),true)
  await tick()
  assert.equal(cloud.handleLink(raw),false)
  assert.equal(errors.length,2)
  assert.match(errors[1][0],/signing in/)
  assert.doesNotMatch(JSON.stringify(errors),/https:|example|token_hash|community_/)
})

test('normal close and dispose invalidate pending handoffs without clearing data or quitting',async () => {
  const {cloud,windows,partitions,browser,clears} = setup()
  await cloud.open('app')
  windows[0].blocked(google)
  await tick()
  windows[0].close()
  assert.equal(cloud.handleLink(link(stateOf(browser[0]))),false)
  await cloud.open('signup')
  assert.equal(windows.length,2)
  assert.equal(partitions.length,1)
  windows[1].blocked(google)
  await tick()
  cloud.dispose()
  cloud.dispose()
  assert.equal(cloud.handleLink(link(stateOf(browser[1]))),false)
  assert.equal(await cloud.open('app'),false)
  assert.equal(await cloud.closeSession(),false)
  assert.deepEqual(clears,[])
  assert.equal(windows.length,2)
})

test('clear needs consent and a normal close, including a draft decision',async () => {
  const {cloud,windows,dialog,prompts,browser,clears} = setup()
  await cloud.open('app')
  const [win] = windows
  win.blocked(google)
  await tick()
  assert.equal(await cloud.closeSession(),false)
  assert.equal(prompts[0].cancelId,0)
  assert.equal(prompts[0].defaultId,0)
  assert.match(prompts[0].detail,/local workspaces/)
  assert.equal(win.isDestroyed(),false)
  assert.equal(cloud.handleLink(link(stateOf(browser[0]))),true)
  win.dirty = true
  win.blocked(google)
  await tick()
  dialog.confirm = 1
  assert.equal(await cloud.closeSession(),false)
  assert.equal(cloud.handleLink(link(stateOf(browser[1]))),false)
  assert.equal(prompts.at(-1).buttons[0],'Keep editing')
  assert.equal(win.isDestroyed(),false)
  assert.deepEqual(clears,[])
  dialog.discard = 1
  assert.equal(await cloud.closeSession(),true)
  assert.equal(win.isDestroyed(),true)
  assert.deepEqual(clears,['data','auth'])
})

test('no navigation during close and clearing, including delayed completion',async () => {
  const {cloud,windows,dialog,browser,s,clears} = setup()
  await cloud.open('signin')
  const [win] = windows
  win.blocked(google)
  await tick()
  dialog.confirm = 1
  let finish
  s.clearData = () => new Promise(resolve => { finish = resolve })
  const close = win.close.bind(win)
  win.close = () => {}
  const clearing = cloud.closeSession()
  await tick()
  assert.equal(finish,undefined)
  assert.equal(await cloud.open('app'),false)
  close()
  await tick()
  assert.equal(cloud.handleLink(link(stateOf(browser[0]))),false)
  assert.equal(await cloud.open('upgrade'),false)
  assert.equal(await cloud.closeSession(),false)
  assert.equal(windows.length,1)
  assert.deepEqual(clears,[])
  finish()
  assert.equal(await clearing,true)
  assert.deepEqual(clears,['auth'])
  assert.equal(await cloud.open('app'),true)
  assert.equal(windows.length,2)
})

test('quitting waits until the data being cleared is gone',async () => {
  const {cloud,windows,dialog,s,clears} = setup()
  await cloud.open('app')
  dialog.confirm = 1
  let finish
  s.clearData = () => new Promise(resolve => { finish = resolve })
  const clearing = cloud.closeSession()
  await tick()
  assert.equal(windows[0].isDestroyed(),true)
  let closed = false
  const quitting = cloud.closeWindows({force:true}).then(() => { closed = true })
  await tick()
  assert.equal(closed,false)
  finish()
  await quitting
  assert.deepEqual(clears,['auth'])
  assert.equal(await clearing,true)
})

test('clear works with Cloud closed and reports incomplete deletion without leaking details',async () => {
  const {cloud,windows,partitions,s,dialog,errors} = setup(prod)
  assert.equal(await cloud.closeSession(),false)
  assert.deepEqual(partitions,[])
  dialog.confirm = 1
  s.clearData = async () => { throw Error('sensitive details') }
  assert.equal(await cloud.closeSession(),false)
  assert.deepEqual(partitions,[{name:'persist:community-cloud-prod',options:undefined}])
  assert.deepEqual(windows,[])
  assert.equal(errors.length,1)
  assert.doesNotMatch(JSON.stringify(errors),/sensitive/)
  s.clearData = async () => {}
  assert.equal(await cloud.closeSession(),true)
})

test('a window that never closes keeps its storage and can be retried',async t => {
  const {cloud,windows,dialog,clears,errors,canceled} = setup()
  await cloud.open('app')
  const [win] = windows
  const close = win.close.bind(win)
  win.close = () => {}
  dialog.confirm = 1
  let timeout
  t.mock.method(global,'setTimeout',(fn,ms) => {
    assert.equal(ms,waits.usual)
    timeout = fn
  })
  const clearing = cloud.closeSession()
  await tick()
  timeout()
  assert.equal(await clearing,false)
  assert.equal(errors.length,1)
  assert.equal(win.isDestroyed(),false)
  assert.deepEqual(clears,[])
  assert.equal(canceled(beta+'/app'),false)
  win.close = close
  assert.equal(await cloud.closeSession(),true)
  assert.deepEqual(clears,['data','auth'])
  assert.equal(canceled(beta+'/app'),true)
})

test('a browser sign-in resumes the requested billing panel once, after Continue',async () => {
  const {cloud,windows,browser} = setup()
  await cloud.open('upgrade')
  const [win] = windows
  const visit = path => win.webContents.emit('did-navigate',{},beta+path)
  visit('/login?next=%2Fapp%2Fsettings#plan')
  win.blocked(google)
  await tick()
  assert.equal(cloud.handleLink(link(stateOf(browser[0]))),true)
  visit('/auth/continue')
  assert.equal(win.loads.length,2)
  visit('/app')
  assert.equal(win.loads[2],beta+'/app/settings#plan')
  visit('/app')
  assert.equal(win.loads.length,3)
})

test('never interrupts a hosted checkout or sends a token to another registered app',async () => {
  const {cloud,windows,browser,errors} = setup(beta,{isPackaged:true,isDefaultProtocolClient:()=>false,setAsDefaultProtocolClient() {}})
  await cloud.open('upgrade')
  const [win] = windows
  win.blocked(google)
  await tick()
  assert.equal(browser.length,0)
  assert.match(errors[0][1],/Another app opens Azaris sign-in links/)
  for (const url of [beta+'/auth/continue','https://checkout.stripe.com/c/pay','https://billing.stripe.com/p/session']) {
    win.webContents.getURL = () => url
    await cloud.open('app')
    assert.equal(win.loads.length,1)
  }
})

test('takes over the sign-in links before opening the browser',async () => {
  let mine = false
  const claims = []
  const {cloud,windows,browser,errors} = setup(beta,{isDefaultProtocolClient:() => mine,
    setAsDefaultProtocolClient(scheme) { claims.push(scheme); mine = true }})
  await cloud.open('app')
  windows[0].blocked(google)
  await tick()
  assert.deepEqual(claims,['azaris-community'])
  assert.equal(browser.length,1)
  assert.deepEqual(errors,[])
})

test('a copy the system cannot hand a link to never opens the browser or claims the links',async () => {
  const claims = []
  for (const [app,options] of [[{isPackaged:false},{}],[{isPackaged:true},{getsLinks:false}]]) {
    const {cloud,windows,browser,errors} = setup(beta,{...app,isDefaultProtocolClient:() => false,
      setAsDefaultProtocolClient:scheme => claims.push(scheme)},undefined,options)
    await cloud.open('app')
    windows[0].blocked(google)
    await tick()
    assert.equal(browser.length,0)
    assert.match(errors[0][1],/runs from source/)
  }
  assert.deepEqual(claims,[])
})

test('another request cancels a pending sign-in, and a failed callback never redirects to billing',async () => {
  const {cloud,windows,browser} = setup()
  await cloud.open('upgrade')
  const [win] = windows
  win.blocked(google)
  await tick()
  await cloud.open('signup')
  assert.equal(cloud.handleLink(link(stateOf(browser[0]))),false)
  await cloud.open('upgrade')
  win.blocked(google)
  await tick()
  assert.equal(cloud.handleLink(link(stateOf(browser[1]))),true)
  win.webContents.emit('did-navigate',{},beta+'/login?error=expired')
  win.webContents.emit('did-navigate',{},beta+'/app')
  assert.equal(win.loads.length,4)
})

test('going to the local workspace and back keeps the sign-in that waits in the browser',async t => {
  let now = 100
  t.mock.method(Date,'now',() => now)
  const {cloud,windows,browser} = setup()
  await cloud.open('app')
  const [win] = windows
  win.webContents.getURL = () => beta+'/login'
  win.blocked(google)
  await tick()
  win.visible = false
  assert.equal(await cloud.open('app'),true)
  assert.deepEqual([win.visible,win.loads.length],[true,1])
  // One that ran out starts over.
  now += 600_000
  await cloud.open('app')
  assert.equal(win.loads.length,2)
  assert.equal(cloud.handleLink(link(stateOf(browser[0]))),false)
})

test('profile review opens only on beta, with no file arguments, and resumes once after sign-in',async () => {
  const production = setup(prod)
  assert.equal(await production.cloud.open('import'),false)
  assert.deepEqual(production.windows,[])
  const {cloud,windows,browser} = setup()
  assert.equal(await cloud.open('import?path=local'),false)
  assert.equal(await cloud.open('import'),true)
  const [win] = windows
  assert.deepEqual(win.loads,[beta+'/app/import-community'])
  const visit = path => win.webContents.emit('did-navigate',{},beta+path)
  visit('/login?next=%2Fapp%2Fimport-community')
  win.blocked(google)
  await tick()
  assert.equal(cloud.handleLink(link(stateOf(browser[0]))),true)
  visit('/auth/continue')
  assert.equal(win.loads.length,2)
  visit('/app')
  assert.equal(win.loads[2],beta+'/app/import-community')
  visit('/app')
  assert.equal(win.loads.length,3)
})

test('the official Mac app keeps its session, sign-in state and link scheme',async t => {
  let now = 100
  t.mock.method(Date,'now',() => now)
  const {cloud,windows,partitions,browser,errors} = setup(prod,undefined,official)
  await cloud.open('app')
  assert.equal(partitions[0].name,'persist:azaris-web')
  windows[0].blocked(google)
  await tick()
  const state = stateOf(browser[0])
  assert.match(state,/^[A-Za-z0-9_-]{32}$/)
  assert.doesNotMatch(state,/^community_/)
  assert.equal(cloud.handleLink(link(state)),false)
  now += 15*60_000-1
  assert.equal(cloud.handleLink(link(state).replace('azaris-community','azaris-desktop')),true)
  assert.ok(windows[0].loads[1].startsWith(prod+'/api/auth/callback?'))
  windows[0].blocked(google)
  await tick()
  now += 15*60_000
  assert.equal(cloud.handleLink(link(stateOf(browser[1])).replace('azaris-community','azaris-desktop')),false)
  assert.match(errors[0][1],/within 15 minutes/)
})

test('the page looks like Chrome, not like an embedded app',async () => {
  const {cloud,s} = setup()
  await cloud.open('app')
  assert.equal(s.agent,'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.0.0 Safari/537.36')
})

test('microphone, notifications, copy and full screen are for this Cloud only',async t => {
  onPlatform(t,'linux')
  const {cloud,s,permission,asked} = setup()
  await cloud.open('app')
  const page = {requestingUrl:beta+'/app'}
  for (const name of ['notifications','clipboard-sanitized-write','fullscreen']) {
    assert.equal(await permission(name,page),true,name)
    assert.equal(await permission(name),true,name)
    assert.equal(s.check(null,name,beta+'/'),true,name)
    for (const other of ['https://evil.test/',prod+'/','https://checkout.stripe.com/','null','']) {
      assert.equal(await permission(name,{requestingUrl:other || 'about:blank'}),false,other)
      assert.equal(s.check(null,name,other),false,other)
    }
  }
  assert.equal(await permission('media',{...page,mediaTypes:['audio']}),true)
  assert.equal(s.check(null,'media',beta+'/',{mediaType:'audio'}),true)
  for (const mediaTypes of [['video'],['audio','video'],[],undefined]) assert.equal(await permission('media',{...page,mediaTypes}),false)
  assert.equal(s.check(null,'media',beta+'/',{mediaType:'video'}),false)
  assert.equal(await permission('media',{requestingUrl:'https://preview.example.dev/',mediaTypes:['audio']}),false)
  for (const name of ['geolocation','clipboard-read','display-capture','midi','hid','serial','usb','openExternal','fileSystem',
    'local-network-access','loopback-network','pointerLock','keyboardLock','idle-detection','unknown']) {
    assert.equal(await permission(name,page),false,name)
    assert.equal(s.check(null,name,beta+'/'),false,name)
  }
  assert.deepEqual(asked,[]) // Only macOS has its own microphone permission.
})

test('macOS is asked about the microphone only when a page asks for it',async t => {
  onPlatform(t,'darwin')
  const {cloud,s,permission,mac,asked} = setup()
  await cloud.open('app')
  s.check(null,'media',beta+'/',{mediaType:'audio'})
  await permission('notifications',{requestingUrl:beta+'/app'})
  await permission('media',{requestingUrl:'https://evil.test/',mediaTypes:['audio']})
  assert.deepEqual(asked,[])
  const ask = () => permission('media',{requestingUrl:beta+'/app',mediaTypes:['audio']})
  assert.equal(await ask(),true)
  assert.deepEqual(asked.splice(0),['status microphone'])
  for (const answer of [true,false]) {
    Object.assign(mac,{status:'not-determined',answer})
    assert.equal(await ask(),answer)
    assert.deepEqual(asked.splice(0),['status microphone','ask microphone'])
  }
  for (const status of ['denied','restricted']) {
    mac.status = status
    assert.equal(await ask(),false)
  }
  assert.ok(!asked.includes('ask microphone'))
})

test('a window the site opens has the same limits as the main one and closes with it',async () => {
  const {cloud,windows,browser,opened,prompts,dialog,kept} = setup()
  await cloud.open('app')
  const [main] = windows
  assert.equal(main.openChild('https://example.org/'),undefined)
  assert.deepEqual(browser.splice(0),['https://example.org/'])
  const child = main.openChild(beta+'/app/preview')
  assert.deepEqual(opened,[main,child])
  const prefs = child.options.webPreferences
  assert.equal(prefs.preload,undefined)
  assert.equal(prefs.sandbox && prefs.contextIsolation && prefs.webSecurity,true)
  assert.equal(prefs.nodeIntegration || prefs.webviewTag || prefs.devTools,false)
  child.emit('ready-to-show')
  assert.ok(child.visible)
  // Same events, same answers, in both windows and in a window the child opens.
  const nested = child.openChild(beta+'/app/more')
  for (const win of [main,child,nested]) {
    for (const event of ['will-navigate','will-redirect']) {
      assert.equal(win.blocked(beta+'/app/x',event),false)
      assert.equal(win.blocked('https://checkout.stripe.com/c/pay',event),false)
      assert.ok(win.blocked('http://127.0.0.1:3212/',event))
      assert.ok(win.blocked('file:///etc/hosts',event))
      assert.ok(win.blocked('https://example.org/page',event))
    }
    assert.ok(win.blocked('http://localhost:3212/','will-frame-navigate',{isMainFrame:false}))
    assert.equal(win.popup('https://example.org/popup'),'deny')
    assert.ok(prevented(win.webContents,'will-attach-webview'))
    assert.deepEqual(browser.splice(0),['https://example.org/page','https://example.org/page','https://example.org/popup'])
  }
  child.dirty = true
  child.close()
  assert.match(prompts.at(-1).message,/Discard/)
  assert.equal(child.isDestroyed(),false)
  assert.equal(kept.length,1) // The app learns that a quit was called off.
  dialog.discard = 1
  cloud.dispose()
  assert.ok([main,child,nested].every(win => win.isDestroyed()))
  assert.equal(kept.length,1)
})

test('a new window whose first address leaves Cloud closes instead of staying open unseen',async () => {
  const {cloud,windows,browser} = setup()
  await cloud.open('app')
  const [main] = windows
  for (const url of ['https://example.org/consent','http://127.0.0.1:3212/','zoommtg://x']) {
    const child = main.openChild(beta+'/connect')
    child.loads.length = 0 // Nothing has loaded yet.
    child.webContents.getURL = () => ''
    assert.ok(child.blocked(url,'will-redirect'))
    await tick()
    assert.ok(child.isDestroyed(),url)
  }
  assert.deepEqual(browser,['https://example.org/consent'])
  // One that already shows a page keeps it.
  const child = main.openChild(beta+'/app/preview')
  assert.ok(child.blocked('https://example.org/'))
  assert.ok(main.blocked('https://example.org/'))
  await tick()
  assert.equal(child.isDestroyed() || main.isDestroyed(),false)
})

test('clearing Cloud data closes every Cloud window first, and a kept draft stops it',async () => {
  const {cloud,windows,dialog,clears} = setup()
  await cloud.open('app')
  const [main] = windows
  const child = main.openChild(beta+'/app/preview')
  child.dirty = true
  dialog.confirm = 1
  assert.equal(await cloud.closeSession(),false)
  assert.equal(main.isDestroyed() || child.isDestroyed(),false)
  assert.deepEqual(clears,[])
  dialog.discard = 1
  assert.equal(await cloud.closeSession(),true)
  assert.ok(main.isDestroyed() && child.isDestroyed())
  assert.deepEqual(clears,['data','auth'])
})

test('downloads use the normal save dialog, and an empty download window closes itself',async () => {
  const {cloud,windows,s} = setup()
  await cloud.open('app')
  const [main] = windows
  const start = wc => {
    const item = Object.assign(new EventEmitter(),{setSavePath:() => assert.fail('no path may be chosen for the owner'),setSaveDialogOptions() {}})
    let blocked = false
    s.emit('will-download',{preventDefault:() => { blocked = true }},item,wc)
    return {item,blocked}
  }
  const plain = start(main.webContents)
  assert.equal(plain.blocked,false)
  plain.item.emit('done',{},'completed')
  assert.equal(main.isDestroyed(),false)
  const preview = main.openChild(beta+'/app/preview'), empty = main.openChild(beta+'/file')
  empty.webContents.getURL = () => ''
  start(preview.webContents).item.emit('done',{},'completed')
  assert.equal(preview.isDestroyed(),false)
  const {item} = start(empty.webContents)
  assert.equal(empty.isDestroyed(),false)
  item.emit('done',{},'cancelled')
  assert.ok(empty.isDestroyed())
  cloud.dispose()
  assert.equal(start(main.webContents).blocked,true)
})

test('an unreachable site shows a page that retries, with no dialog and no token',async () => {
  const {cloud,windows,errors,canceled,browser} = setup()
  await cloud.open('app')
  const [win] = windows
  win.fail = {code:'ERR_INTERNET_DISCONNECTED',errno:-106}
  assert.equal(await cloud.open('upgrade'),false)
  const page = win.loads.at(-1), html = decodeURIComponent(page)
  assert.match(page,/^data:text\/html/)
  assert.match(html,/Can’t reach Azaris Cloud/)
  assert.ok(html.includes('href="'+beta+'/app/settings#plan"'))
  assert.equal(canceled(page),false)
  assert.equal(canceled(page+'x'),true)
  assert.deepEqual(errors,[])
  const failed = (code,url,isMainFrame = true) => {
    const before = win.loads.length
    win.webContents.emit('did-fail-load',{},code,'',url,isMainFrame)
    return win.loads.length > before ? decodeURIComponent(win.loads.at(-1)) : undefined
  }
  // Stopped or blocked by the app, or only part of a page.
  assert.equal(failed(-3,beta+'/app'),undefined)
  assert.equal(failed(-20,beta+'/app'),undefined)
  assert.equal(failed(-106,'https://example.org/frame',false),undefined)
  for (const url of [beta+'/api/auth/callback?token_hash=secret','https://evil.test/?q=secret','not a url']) {
    assert.ok(failed(-105,url).includes('href="'+beta+'/app"'))
    assert.doesNotMatch(decodeURIComponent(win.loads.at(-1)),/secret|evil/)
  }
  assert.ok(failed(-105,beta+'/app?q="><script>').includes('q=&#34;&#62;&#60;script&#62;'))
  assert.deepEqual(browser,[])
})

test('the way back to this computer is a link on the page shown offline, and on no page of Cloud',async () => {
  let left = 0
  const {cloud,windows,browser} = setup(beta,undefined,undefined,{leave:() => { left++ }})
  await cloud.open('app')
  const [win] = windows
  assert.equal(win.blocked('azaris-place:computer'),true)
  assert.equal(left,0)
  win.fail = {code:'ERR_INTERNET_DISCONNECTED',errno:-106}
  await cloud.open('upgrade')
  const html = decodeURIComponent(win.loads.at(-1))
  assert.ok(html.includes('href="azaris-place:computer">Use this computer</a>'))
  // The page tries again by itself, and that must stay the first link.
  assert.ok(html.indexOf('>Try again<') < html.indexOf('>Use this computer<'))
  assert.equal(win.blocked('azaris-place:computer'),true)
  assert.equal(left,1)
  assert.deepEqual(browser,[])
})

test('two windows that lose the connection together each show their own page',async () => {
  const {cloud,windows,canceled} = setup()
  await cloud.open('app')
  const [main] = windows
  const child = main.openChild(beta+'/app/preview')
  for (const win of [main,child]) win.webContents.emit('did-fail-load',{},-106,'',win.loads[0],true)
  const pages = [main,child].map(win => win.loads.at(-1))
  assert.notEqual(pages[0],pages[1])
  // The requests arrive after both windows failed.
  assert.equal(canceled(pages[0],'mainFrame',main.webContents),false)
  assert.equal(canceled(pages[1],'mainFrame',child.webContents),false)
  assert.equal(canceled(pages[0],'mainFrame',child.webContents),true)
  assert.equal(canceled(pages[0],'mainFrame',null),true)
})

test('connecting an app ends back in Cloud, only after this window sent the owner to the browser',async () => {
  const {cloud,windows,browser} = setup()
  const done = 'azaris-community://integrations/done?status=connected&provider=gmail&next=https://evil.test&message=Done%20%26%20ready'
  assert.equal(cloud.handleLink(done),false)
  await cloud.open('app')
  const [win] = windows
  assert.equal(cloud.handleLink(done),false)
  win.popup('https://connect.example.org/start')
  assert.equal(browser.length,1)
  assert.equal(cloud.handleLink(done.replace('azaris-community','azaris-desktop')),false)
  assert.equal(cloud.handleLink(done),true)
  await tick()
  assert.equal(win.loads.at(-1),beta+'/app/integrations?status=connected&provider=gmail&message=Done+%26+ready')
  const count = win.loads.length
  win.webContents.getURL = () => 'https://checkout.stripe.com/c/pay'
  assert.equal(cloud.handleLink(done),true)
  assert.equal(win.loads.length,count)
  win.webContents.getURL = () => beta+'/login'
  win.blocked(google)
  await tick()
  assert.equal(cloud.handleLink(done),true)
  assert.equal(win.loads.length,count)
  assert.equal(cloud.handleLink(link(stateOf(browser.at(-1)))),true) // The sign-in still finishes.
})

test('settings open at this computer only where the page can reach this app',async () => {
  for (const [options,path] of [[{},'/app/settings'],[{bridge:{preload:'/app/cloud-preload.cjs'}},'/app/settings'],[{bridge},'/app/settings#computer']]) {
    const {cloud,windows} = setup(prod,undefined,official,options)
    await cloud.open('settings')
    assert.deepEqual(windows[0].loads,[prod+path])
  }
})

const bridge = {preload:'/app/web-preload.js', settings:true}

test('only the main window gets the preload, never one the site opens',async () => {
  const plain = setup(prod)
  await plain.cloud.open('app')
  assert.equal(plain.windows[0].options.webPreferences.preload,undefined)
  assert.equal(plain.windows[0].options.webPreferences.additionalArguments,undefined)
  const {cloud,windows} = setup(prod,undefined,official,{bridge})
  await cloud.open('app')
  const prefs = windows[0].options.webPreferences
  assert.equal(prefs.preload,bridge.preload)
  assert.deepEqual(prefs.additionalArguments,['--azaris-web-origin='+prod,'--azaris-app-version=1.2.3'])
  assert.deepEqual([prefs.sandbox,prefs.contextIsolation,prefs.nodeIntegration,prefs.devTools],[true,true,false,false])
  const child = windows[0].openChild(prod+'/app/preview')
  assert.equal(child.options.webPreferences.preload,undefined)
  assert.equal(child.options.webPreferences.additionalArguments,undefined)
})

test('a request is trusted only from Cloud’s own page, in the main window’s top frame',async () => {
  const {cloud,windows} = setup(prod,undefined,official,{bridge})
  assert.equal(cloud.trusts({sender:{},senderFrame:{url:prod+'/app'}}),false)
  await cloud.open('app')
  const wc = windows[0].webContents
  const from = (url,sender = wc,frame = wc.mainFrame) => {
    wc.mainFrame.url = url
    return cloud.trusts({sender,senderFrame:frame})
  }
  assert.equal(from(prod+'/app'),true)
  for (const url of [beta+'/app',prod+'.evil.example/app','https://checkout.stripe.com/c/pay','http://azaris.ai/app','data:text/html,x','about:blank',undefined]) {
    assert.equal(from(url),false,url)
  }
  assert.equal(from(prod+'/app',wc,{url:prod+'/app'}),false,'a frame inside the page')
  assert.equal(from(prod+'/app',wc,null),false,'a page that went away')
  const child = windows[0].openChild(prod+'/app/preview')
  assert.equal(from(prod+'/app',child.webContents,child.webContents.mainFrame),false,'a window the site opened')
  assert.equal(from(prod+'/app',wc),true)
  // And nothing is told to a page that isn't Cloud's.
  cloud.send('web-update:changed',{kind:'idle'})
  await windows[0].loadURL('https://checkout.stripe.com/c/pay')
  cloud.send('web-update:changed',{kind:'ready'})
  assert.deepEqual(wc.sent,[['web-update:changed',{kind:'idle'}]])
})

test('the main process itself asks Cloud whether the owner is signed in',async () => {
  const {cloud,s,windows} = setup(prod,undefined,official,{bridge})
  let answer, asked = []
  s.fetch = async (...args) => { asked.push(args); return answer() }
  const json = (body,ok = true) => () => ({ok,json:async () => body})
  answer = json({id:'u1'})
  assert.equal(await cloud.signedIn(),false)
  assert.deepEqual(asked,[],'nothing is sent before Cloud was opened')
  await cloud.open('app')
  assert.equal(await cloud.signedIn(),true)
  assert.equal(asked[0][0],prod+'/api/me')
  assert.equal(asked[0][1].redirect,'error')
  for (const bad of [json({id:'u1'},false),json({}),json({id:''}),json({id:7}),json(null),
    () => ({ok:true,json:async () => { throw Error('html') }}),() => { throw Error('offline') }]) {
    answer = bad
    assert.equal(await cloud.signedIn(),false)
  }
  // An answer that arrives after its page is gone says nothing.
  let late
  answer = () => new Promise(resolve => { late = resolve })
  const asking = cloud.signedIn()
  windows[0].destroy()
  late({ok:true,json:async () => ({id:'u1'})})
  assert.equal(await asking,false)
})

test('Mac access can show Cloud’s own pages and no others, and never over a checkout',async () => {
  const seen = []
  const {cloud,windows} = setup(prod,undefined,official,{bridge,navigated:url => seen.push(url)})
  for (const url of [beta+'/app','https://example.org/app','javascript:alert(1)','file:///etc/hosts',null]) cloud.show(url)
  assert.equal(windows.length,0)
  cloud.show(prod+'/desktop/pair?d=1')
  await tick()
  assert.deepEqual(windows[0].loads,[prod+'/desktop/pair?d=1'])
  windows[0].webContents.emit('did-navigate',{},prod+'/app?mac=paired')
  windows[0].webContents.emit('did-navigate',{},'data:text/html,offline')
  assert.deepEqual(seen,[prod+'/app?mac=paired'])
  await windows[0].loadURL('https://checkout.stripe.com/c/pay')
  assert.equal(cloud.busy(),true)
  windows[0].visible = false
  cloud.show(prod+'/app/settings')
  await tick()
  assert.equal(windows[0].loads.length,2)
  assert.equal(windows[0].visible,true)
})

test('links go through the browser Mac access picked, and a waiting sign-in counts as busy',async () => {
  const opened = []
  const {cloud,windows,browser} = setup(prod,{isDefaultProtocolClient:() => true},official,{bridge,browse:async url => { opened.push(url) }})
  await cloud.open('app')
  windows[0].blocked('https://example.org/')
  assert.equal(cloud.busy(),false)
  windows[0].blocked(google)
  await tick()
  await tick()
  assert.equal(cloud.busy(),true)
  assert.equal(opened[0],'https://example.org/')
  assert.match(opened[1],/^https:\/\/azaris\.ai\/desktop\/signin\?s=/)
  assert.deepEqual(browser,[])
})
