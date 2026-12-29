// Main process only. Nothing here takes a workspace, a return URL or renderer IPC.
const {targets} = require('./cloud-target.cjs')
const {ownPage, topLevel, destination, resourceAllowed, permissionAllowed, microphoneAllowed, browserUserAgent, connectReturn} = require('./cloud-policy.cjs')
const {takesCodes, newAttempt, parseLink, exchange} = require('./cloud-signin.cjs')
const {cannotReach, offlinePage} = require('./offline-page.cjs')
const {raise} = require('./one-window.cjs')
const {closePage, askToDiscard, waits} = require('./page-closing.cjs')

const production = targets.production.origin
const beta = targets.beta.origin
const routes = new Map([
  ['app','/app'], ['signin','/app'], ['signup','/signup'], ['upgrade','/app/settings#plan'],
  ['import','/app/import-community'], ['settings','/app/settings'],
])
const backLink = 'azaris-place:computer'
const pending = new WeakMap() // one browser handoff per app, held only in memory

// A page here has what a browser tab has. The main page also gets
// bridge.preload, which windows the site opens never do. bridge.settings says
// that Cloud's settings can reach this computer.
const sandboxed = {sandbox:true, contextIsolation:true, webSecurity:true, nodeIntegration:false, webviewTag:false,
  devTools:false, spellcheck:true}

/** Makes this copy the one that opens the links, and tells whether it is. */
function claimLinks(app, scheme) {
  if (app.isDefaultProtocolClient(scheme)) return true
  app.setAsDefaultProtocolClient(scheme)
  return app.isDefaultProtocolClient(scheme)
}

// createPage(options) makes Cloud's page in the app's window (one-window.cjs) and
// present(page) brings it forward. opened(window), kept() and navigated(url) tell
// main what happened. request is fetch. getsLinks is whether the system can hand
// this copy a link at all. leave() shows the workspace on this computer.
function createCloud({app,createPage,present,session,shell,dialog,systemPreferences,identity,origin,bridge,leave = () => {},
  getsLinks = app?.isPackaged !== false,
  browse = url => shell.openExternal(url),request = fetch,opened = () => {},kept = () => {},navigated = () => {}}) {
  if (origin !== production && origin !== beta) throw Error('Invalid Azaris Cloud origin')
  const {scheme,signin,partitions} = identity
  const partition = origin === beta ? partitions.beta : partitions.production
  // Windows the site opened itself, such as a preview. win is Cloud's page in
  // the app's window. Both have what is used here of a window.
  const children = new Set()
  let isolated, win, closingAll = false, deleting = null, usedBrowser = false, disposed = false, clearing = false
  let requestedPath = null, resumePath = null
  const offline = new WeakMap() // the offline page each window may load

  function cloudSession() {
    if (isolated) return isolated
    const s = session.fromPartition(partition)
    // Windows the site opens itself still say Electron. Only app.userAgentFallback
    // changes those, and the local workspaces look for that name.
    s.setUserAgent(browserUserAgent(s.getUserAgent()))
    s.setPermissionRequestHandler((wc,permission,done,details) => {
      if (!permissionAllowed(permission,details?.requestingUrl || wc.getURL(),origin,details?.mediaTypes)) return done(false)
      if (permission !== 'media' || process.platform !== 'darwin') return done(true)
      // The page asked for the microphone, so macOS may ask now, never earlier.
      void microphoneAllowed(systemPreferences).then(done,() => done(false))
    })
    s.setPermissionCheckHandler((_wc,permission,requester,details) =>
      permissionAllowed(permission,requester,origin,[details?.mediaType === 'video' ? 'video' : 'audio']))
    s.setDevicePermissionHandler(() => false)
    s.setDisplayMediaRequestHandler((_request,done) => done({}))
    // Without a path set here, the app shows the usual save dialog.
    s.on('will-download',(event,item,wc) => {
      if (disposed || clearing) return event.preventDefault()
      // A link that opened a new window only to download leaves it empty.
      const empty = [...children].find(child => child.webContents === wc && !wc.getURL())
      if (empty) item.once('done',() => { if (!empty.isDestroyed()) empty.close() })
    })
    s.webRequest.onBeforeRequest(({url,resourceType,webContents},done) => {
      const allowed = resourceType === 'mainFrame' ? topLevel(url,origin) || (webContents && url === offline.get(webContents)) : resourceAllowed(url)
      done({cancel:disposed || !(win || children.size) || !allowed})
    })
    isolated = s
    return s
  }

  function forget(window) {
    if (pending.get(app)?.window === window) pending.delete(app)
  }

  function signinFailed() {
    dialog.showErrorBox('Could not continue signing in','Reopen Azaris Cloud and start a new sign-in. Use the latest link within '+signin.minutes+' minutes.')
  }

  async function startSignin() {
    const window = win
    if (disposed || clearing || !window || window.isDestroyed()) return
    let attempt
    try {
      // The link must come back to this copy, never to another app that opens
      // the same links. Password login remains available.
      if (!getsLinks || !claimLinks(app,scheme)) {
        forget(window)
        dialog.showErrorBox('Can’t sign in through your browser',getsLinks
          ? 'Another app opens Azaris sign-in links on this computer. Quit other copies of Azaris and try again, or sign in with email and password.'
          : 'This copy runs from source, so your browser can’t return you to it. Sign in with email and password, or use an installed copy of Azaris.')
        return
      }
      attempt = {window,requestedPath,expires:Date.now()+signin.minutes*60_000}
      pending.set(app,attempt)
      const codes = await takesCodes(request,origin)
      // Meanwhile the window closed, or the owner chose something else.
      if (pending.get(app) !== attempt) return
      Object.assign(attempt,newAttempt(signin,codes))
      // Never pass the provider URL or its query to the browser. It belongs to this window's session.
      await browse(origin+'/desktop/signin?s='+attempt.state)
    } catch {
      if (attempt && pending.get(app) !== attempt) return
      forget(window)
      dialog.showErrorBox('Could not open your browser','Reload Azaris Cloud and try signing in again.')
    }
  }

  function openInBrowser(raw) {
    usedBrowser = true
    void browse(new URL(raw).href).catch(() =>
      dialog.showErrorBox('Could not open the link','Check your default browser or mail app and try again.'))
  }

  // The same limits for the main window and every window the site opens.
  function protect(window) {
    const wc = window.webContents
    opened(window)
    const onCloud = () => ownPage(wc.getURL(),origin)
    // True when the page may load here. Otherwise it goes where it belongs.
    function route(raw,trusted) {
      const where = destination(raw,origin)
      if (where === 'signin' && trusted && onCloud()) void startSignin()
      if (where === 'external' && !disposed && !clearing) openInBrowser(raw)
      return where === 'stay'
    }
    const guard = (event,raw) => {
      const url = event.url ?? raw
      // Only the page this app shows while Cloud can't be reached has this link.
      if (url === backLink) {
        event.preventDefault()
        if (wc.getURL() === offline.get(wc)) leave()
        return
      }
      const allowed = event.isMainFrame === false ? resourceAllowed(url)
        : route(url,!event.initiator || event.initiator === wc.mainFrame)
      if (allowed) return
      event.preventDefault()
      // A new window whose first address went elsewhere has nothing to show, and
      // unseen it would hold up updates.
      if (event.isMainFrame !== false && children.has(window) && !wc.getURL()) {
        setImmediate(() => { if (!window.isDestroyed()) window.destroy() })
      }
    }
    wc.on('will-navigate',guard)
    wc.on('will-redirect',guard)
    wc.on('will-frame-navigate',event => {
      if (!event.isMainFrame) guard(event)
    })
    wc.setWindowOpenHandler(({url,referrer}) => {
      if (!route(url,!referrer?.url || ownPage(referrer.url,origin)) || !onCloud() || clearing) return {action:'deny'}
      return {action:'allow', overrideBrowserWindowOptions:{
        width:1100, height:800, minWidth:480, minHeight:360, show:false, backgroundColor:'#141517', webPreferences:sandboxed,
      }}
    })
    wc.on('did-create-window',child => {
      children.add(child)
      child.once('closed',() => children.delete(child))
      child.once('ready-to-show',() => child.show())
      protect(child)
    })
    wc.on('will-attach-webview',event => event.preventDefault())
    wc.on('did-fail-load',(_event,code,_description,raw,isMainFrame) => {
      if (!isMainFrame || !cannotReach(code) || disposed || window.isDestroyed()) return
      // Never keep a sign-in callback, which holds a token, on the page.
      const retry = topLevel(raw,origin) && !new URL(raw).pathname.startsWith('/api/') ? raw : origin+'/app'
      const page = offlinePage(retry,undefined,{label:'Use this computer',url:backLink})
      offline.set(wc,page)
      void window.loadURL(page).catch(() => {})
    })
    wc.on('will-prevent-unload',event => askToDiscard(event,window,{dialog, message:'Discard unsaved Cloud changes?',
      show:() => window === win ? bringForward() : raise(window), kept}))
  }

  function createWindow() {
    const window = createPage({title:'Azaris Cloud',
      webPreferences:{...sandboxed, session:cloudSession(), ...(bridge && {preload:bridge.preload,
        additionalArguments:['--azaris-web-origin='+origin,'--azaris-app-version='+app.getVersion()]})}})
    const wc = window.webContents
    protect(window)
    // The magic-link callback first asks the owner to continue. Only a
    // completed sign-in landing can resume the original plans or profile review request.
    wc.on('did-navigate',(_event,raw) => {
      if (window !== win || clearing || disposed || raw.startsWith('data:')) return
      navigated(raw)
      const url = ownPage(raw,origin) ? new URL(raw) : null
      if (url?.pathname === '/auth/continue') return
      const resume = url?.pathname === '/app' && !url.search ? resumePath : null
      resumePath = null
      if (!url || !['/login','/signup'].includes(url.pathname)) {
        requestedPath = null
        forget(window)
      }
      if (resume) void load(resume)
    })
    window.once('closed',() => {
      forget(window)
      if (win === window) {
        win = undefined
        requestedPath = resumePath = null
      }
    })
    return window
  }

  async function load(path,returning = false) {
    let window
    try {
      if (!win || win.isDestroyed()) win = createWindow()
      window = win
      bringForward()
      if (returning) app.focus({steal:true})
      await window.loadURL(origin+path)
      return true
    } catch (error) {
      // Electron errors can contain the full callback URL. Never forward them.
      if (disposed || (window && window !== win) || (!returning && error?.code === 'ERR_ABORTED')) return false
      if (returning) signinFailed()
      else if (!cannotReach(error?.errno)) dialog.showErrorBox('Could not load Azaris Cloud','Check your connection and try opening Cloud again.')
      return false
    }
  }

  // A page the owner is in the middle of: checkout, or a sign-in to confirm.
  function busy() {
    if (!win || win.isDestroyed()) return false
    const raw = win.webContents.getURL()
    return topLevel(raw,origin) && (!ownPage(raw,origin) || new URL(raw).pathname === '/auth/continue')
  }

  const bringForward = () => present(win)

  /** The path of the Cloud page in the window, or undefined on any other page. */
  function path() {
    const raw = win && !win.isDestroyed() ? win.webContents.getURL() : ''
    if (ownPage(raw,origin)) return new URL(raw).pathname
  }
  // Cloud sends anyone else from these pages to its sign-in page.
  const inApp = () => /^\/app(\/|$)/.test(path() ?? '')

  async function open(intent) {
    // Production has no import page. Main explains this before getting here.
    if (disposed || clearing || !routes.has(intent) || (intent === 'import' && origin !== beta)) return false
    if (win && !win.isDestroyed()) {
      // Coming back to Cloud finds the page as it was left, also one that waits
      // for a sign-in in the browser.
      if (busy() || (['app','signin'].includes(intent) && (inApp() || waiting()))) {
        bringForward()
        return true
      }
      forget(win)
    }
    requestedPath = intent === 'upgrade' || intent === 'import' ? routes.get(intent) : null
    resumePath = null
    // Where the page can reach this app, its settings are the ones for this computer.
    return load(routes.get(intent)+(intent === 'settings' && bridge?.settings ? '#computer' : ''))
  }

  /** Mac access brings the window forward, on one of Cloud's own pages when given one. */
  function show(raw) {
    if (disposed || clearing || (raw !== undefined && !ownPage(raw,origin))) return
    if (win && !win.isDestroyed() && (raw === undefined || busy())) return bringForward()
    const url = raw === undefined ? null : new URL(raw)
    void load(url ? url.pathname+url.search+url.hash : '/app')
  }

  /** From Cloud's own page, in the main window's top frame. */
  function trusts(event) {
    if (disposed || clearing || !win || win.isDestroyed() || event.sender !== win.webContents) return false
    const frame = event.senderFrame
    return Boolean(frame) && frame === win.webContents.mainFrame && ownPage(frame.url,origin)
  }

  function send(channel, value) {
    if (disposed || clearing || !win || win.isDestroyed() || !ownPage(win.webContents.getURL(),origin)) return
    try { win.webContents.send(channel,value) } catch {} // The page went away meanwhile.
  }

  /** Asked of the server with this window's own session, never of the page. */
  async function signedIn() {
    if (disposed || clearing || !win) return false
    const window = win
    try {
      const response = await cloudSession().fetch(origin+'/api/me',
        {credentials:'include', redirect:'error', cache:'no-store', signal:AbortSignal.timeout(10_000)})
      const me = response.ok ? await response.json() : null
      // Its sign-in may have been cleared meanwhile.
      return !disposed && !clearing && window === win && typeof me?.id === 'string' && me.id !== ''
    } catch { return false }
  }

  function reload() {
    if (!disposed && !clearing && win && !win.isDestroyed()) win.webContents.reload()
  }

  // An app connected in the browser. Any page could open this link, so it only
  // counts after this window sent the owner to the browser, and it never
  // interrupts a sign-in or checkout.
  function finishConnect(path) {
    if (!usedBrowser) return false
    if (win && !win.isDestroyed() && (busy() || pending.get(app)?.window === win)) bringForward()
    else void load(path)
    app.focus({steal:true})
    return true
  }

  function handleLink(raw) {
    if (disposed || clearing) return false
    const connected = connectReturn(raw,scheme)
    if (connected) return finishConnect(connected)
    const attempt = pending.get(app)
    if (!attempt?.state || attempt.window !== win) return false
    if (Date.now() >= attempt.expires) {
      pending.delete(app)
      signinFailed()
      return false
    }
    const link = parseLink(raw,attempt,scheme)
    if (!link) return false
    if (link.path) finishSignin(attempt,link.path)
    else void trade(attempt,link.code)
    return true
  }

  function finishSignin(attempt,path) {
    pending.delete(app)
    resumePath = attempt.requestedPath
    void load(path,true) // The hosted Continue page still has to verify this sign-in.
  }

  async function trade(attempt,code) {
    const {path,failed} = await exchange(request,origin,code,attempt.verifier)
    // Another sign-in began, the window closed, or the link was opened twice: only the first finishes.
    if (disposed || clearing || pending.get(app) !== attempt || attempt.window !== win) return
    if (path) return finishSignin(attempt,path)
    // Still pending, so the browser page's link can be tried again and a
    // made-up code can't end a real sign-in.
    app.focus({steal:true})
    if (failed === 'expired') return signinFailed()
    dialog.showErrorBox('Could not finish signing in','Azaris Cloud did not answer. Check your connection, then use the link in your browser again.')
  }

  /**
   * Closes every Cloud window for a quit or an update restart. False when a page
   * kept its unsaved work or never answered. See page-closing.cjs for the options.
   */
  async function closeWindows(options) {
    if (closingAll) return false
    closingAll = true
    try {
      for (const window of [...children,win]) {
        if (window && !await closePage(window,options)) return false
      }
      // The owner asked for their data to go, so it goes before the app does.
      if (deleting) await Promise.race([deleting,new Promise(resolve => setTimeout(resolve,waits.forced))])
      return true
    } finally { closingAll = false }
  }

  async function closeSession() {
    if (disposed || clearing) return false
    clearing = true
    try {
      const {response} = await dialog.showMessageBox({
        type:'warning', message:'Clear Azaris Cloud data on this device?',
        detail:'This closes Cloud and clears its cookies and site data in this app. Your browser, Cloud account and local workspaces stay unchanged.',
        buttons:['Cancel','Clear Cloud data'],defaultId:0,cancelId:0,
      })
      if (response !== 1 || disposed) return false
      forget(win)
      // Never clear a live page's storage or force away a draft.
      for (const window of [...children,win]) {
        const closed = window ? await closePage(window) : true
        if (closed === undefined) throw Error('Cloud did not close')
        if (!closed) return false
      }
      const s = cloudSession()
      const deletion = (async () => {
        await s.clearData()
        await s.clearAuthCache()
      })()
      deleting = deletion.catch(() => {})
      await deletion
      usedBrowser = false
      return true
    } catch {
      dialog.showErrorBox('Could not clear Azaris Cloud data','Your Cloud session may still be active. Try clearing Cloud data again.')
      return false
    } finally {
      clearing = false
      deleting = null
    }
  }

  function dispose() {
    if (disposed) return
    disposed = true
    forget(win)
    if (clearing) return
    for (const window of [...children,win]) if (window && !window.isDestroyed()) window.destroy()
  }

  // Also while the owner is signing in with their browser.
  function waiting() {
    const attempt = pending.get(app)
    return busy() || Boolean(attempt && attempt.window === win && Date.now() < attempt.expires)
  }

  return {open,show,handleLink,closeSession,closeWindows,busy:waiting,signedIn,trusts,send,reload,dispose,path,inApp}
}

module.exports = {createCloud}
