#!/usr/bin/env node
// Repeatable offline exercise of the real desktop Cloud flow (main.cjs + cloud.cjs + picker).
// Uses an isolated in-memory mock Electron harness and synthetic hosted/OAuth/Stripe responses.
// No external network, real Electron launch, user profile, credentials or browser are used.
'use strict'

const assert = require('node:assert/strict')
const {createHash} = require('node:crypto')
const {EventEmitter} = require('node:events')
const {mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} = require('node:fs')
const {tmpdir} = require('node:os')
const {join, resolve} = require('node:path')
const {runInNewContext} = require('node:vm')

const root = resolve(__dirname, '..')
const desktopDir = join(root, 'apps/desktop')
const runtime = require(join(desktopDir, 'runtime.cjs'))
const {createCloud} = require(join(desktopDir, 'cloud.cjs'))
const {configuration} = require(join(desktopDir, 'packaging.cjs'))
const {stampedIdentity} = require(join(desktopDir, 'identity.cjs'))
const updaterModule = require(join(desktopDir, 'updater.cjs'))
const macAccess = require(join(desktopDir, 'mac-access.cjs'))
const {createOneWindow} = require(join(desktopDir, 'one-window.cjs'))
const {fakeWindows} = require(join(desktopDir, 'test/fake-window.cjs'))

const BETA = 'https://beta.azaris.ai'
const PROD = 'https://azaris.ai'
// The two builds under rehearsal. Their stamps come from the real packaging config.
const BETA_BUILD = {name: 'beta', mode: 'signed-preview', origin: BETA, openLabel: 'Open Azaris Cloud (beta)'}
const PROD_BUILD = {name: 'production', mode: 'release', origin: PROD, openLabel: 'Open Azaris Cloud'}
const community = stampedIdentity('darwin')
// Only macOS packages the beta preview. Its stamp still drives the other platforms here.
const stampFor = (build, platform) => configuration(build.mode,
  ...(platform === 'darwin' || build.mode === 'signed-preview' ? ['darwin', 'arm64'] : [platform, 'x64'])).extraMetadata
const googleAuth = origin => 'https://project.supabase.co/auth/v1/authorize?provider=google&redirect_to=' + origin + '/auth/callback'
const GOOGLE_AUTH = googleAuth(BETA)
const APPLE_AUTH = 'https://auth.azaris.ai/auth/v1/authorize?provider=apple'
const STRIPE_CHECKOUT = 'https://checkout.stripe.com/c/pay/cs_rehearsal_001'
const STRIPE_PORTAL = 'https://billing.stripe.com/p/session/bps_rehearsal_001'

const tick = () => new Promise(resolveTick => setImmediate(resolveTick))

async function flush(turns = 6) {
  for (let i = 0; i < turns; i++) await tick()
}

function deferred() {
  let resolvePromise, rejectPromise
  const promise = new Promise((res, rej) => { resolvePromise = res; rejectPromise = rej })
  return {promise, resolve: resolvePromise, reject: rejectPromise}
}

function readDesktop(rel) {
  return readFileSync(join(desktopDir, rel), 'utf8')
}

function parsePickerLinks() {
  const html = readDesktop('picker/index.html')
  return [...html.matchAll(/<a\b[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g)].map(match => ({
    href: match[1],
    label: match[2].replace(/<[^>]+>/g, '').trim(),
  }))
}

function sha256File(filePath) {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex')
}

function makeCallback(state, {token = 'rehearsal_token_01', email = 'rehearsal+qa@example.invalid', scheme = 'azaris-community'} = {}) {
  const challenge = state.slice(-43)
  const code = Buffer.from(JSON.stringify({token, email, challenge})).toString('base64url')
  return scheme + '://signin?' + new URLSearchParams({code, s: state, email})
}

// Cloud's /api/device-link/exchange: a code is worth nothing without its verifier.
async function exchangeCode(url, {body}) {
  assert.ok([BETA, PROD].some(origin => url === origin + '/api/device-link/exchange'), url)
  const {code, code_verifier: verifier} = JSON.parse(body)
  if (!code) return {status: 400}
  const {token, email, challenge} = JSON.parse(Buffer.from(code, 'base64url'))
  if (createHash('sha256').update(verifier).digest('base64url') !== challenge) return {status: 400}
  return {status: 200, json: async () => ({token_hash: token, type: 'magiclink', email})}
}

function stateFromExternal(url) {
  return new URL(url).searchParams.get('s')
}

// Synthetic in-memory hosted Cloud + Stripe router.
// Models auth cookies per isolated Electron session partition, 302 redirects,
// /auth/continue confirmation or cancellation, plan checkout, and beta import.
function createSyntheticCloudServer() {
  const state = {
    plans: new Map([[BETA, 'free'], [PROD, 'free']]),
    pendingTokens: new Map(), // partitionName -> {origin, email}
    requests: [],
  }

  function handle(rawUrl, partition) {
    state.requests.push({url: rawUrl, partition: partition?.name ?? null})
    const url = new URL(rawUrl)
    const origin = url.origin

    if (origin === 'https://checkout.stripe.com' || origin === 'https://billing.stripe.com') {
      return {status: 200}
    }
    if (origin !== BETA && origin !== PROD) {
      return {status: 404}
    }

    const signedIn = partition?.cookies.get('az_cloud_session') === 'active:' + origin
    const path = url.pathname

    if (path === '/api/auth/callback') {
      const token = url.searchParams.get('token_hash')
      const email = url.searchParams.get('email')
      if (!token || token === 'expired_token_00' || !email) {
        return {status: 302, location: origin + '/login?error=expired'}
      }
      state.pendingTokens.set(partition.name, {origin, email})
      return {status: 302, location: origin + '/auth/continue'}
    }

    if (path === '/auth/continue') {
      return {status: 200}
    }

    if (path === '/login' || path === '/signup') {
      return {status: 200}
    }

    if (path === '/app' || path === '/app/settings' || path === '/app/import-community') {
      if (!signedIn) {
        const next = path + (url.hash || '')
        return {status: 302, location: origin + '/login?next=' + encodeURIComponent(next)}
      }
      if (path === '/app/settings' && url.searchParams.get('checkout') === 'success') {
        state.plans.set(origin, 'pro_test')
      }
      return {status: 200}
    }

    return {status: 200}
  }

  function confirmContinue(win) {
    const partition = win.session
    const pending = state.pendingTokens.get(partition.name)
    assert.ok(pending, 'expected pending /auth/continue handoff for ' + partition.name)
    state.pendingTokens.delete(partition.name)
    partition.cookies.set('az_cloud_session', 'active:' + pending.origin)
    partition.storage.set('cloud_account', pending.email)
    partition.authCache.add('auth:' + pending.origin)
    return win.navigate(pending.origin + '/app')
  }

  function cancelContinue(win) {
    const partition = win.session
    const pending = state.pendingTokens.get(partition.name)
    const origin = pending?.origin ?? new URL(win.webContents.getURL()).origin
    state.pendingTokens.delete(partition.name)
    return win.navigate(origin + '/login?canceled=1')
  }

  function emailPasswordSignin(win, origin, email = 'password+qa@example.invalid', destination = '/app') {
    const partition = win.session
    partition.cookies.set('az_cloud_session', 'active:' + origin)
    partition.storage.set('cloud_account', email)
    partition.authCache.add('auth:' + origin)
    return win.navigate(origin + destination)
  }

  return {state, handle, confirmContinue, cancelContinue, emailPasswordSignin}
}

// Isolated mock Electron environment with persistent per-partition storage,
// real webRequest.onBeforeRequest enforcement, one native window whose pages
// load and navigate, and real open-url / second-instance lifecycle events.
function createMockElectron({
  platform = 'darwin',
  isPackaged = true,
  protocolRegistered = true,
  protocolRegisterSucceeds = true,
  userDataDir,
  server,
  scheme: ownScheme = 'azaris-community',
} = {}) {
  const partitions = new Map()
  const {natives, views, BaseWindow, View} = fakeWindows()
  const external = []
  const prompts = []
  const errors = []
  const focusCalls = []
  const protocolCalls = []
  const ipcHandlers = new Map()
  let menuTemplate = null
  let registered = protocolRegistered
  let quitCalled = false
  let dialogQueue = []
  let syncDialogQueue = []

  function createPartition(name, options) {
    const part = Object.assign(new EventEmitter(), {
      name,
      options,
      cookies: new Map(),
      storage: new Map(),
      authCache: new Set(),
      clearDataCalls: 0,
      clearAuthCacheCalls: 0,
      beforeRequest: null,
      permissionRequest: null,
      permissionCheck: null,
      devicePermission: null,
      displayMedia: null,
      protocol: {
        handlers: new Map(),
        isProtocolHandled(scheme) { return this.handlers.has(scheme) },
        handle(scheme, fn) { this.handlers.set(scheme, fn) },
      },
      getUserAgent: () => 'Mozilla/5.0 (KHTML, like Gecko) Azaris/1.0 Chrome/152.0.0.0 Electron/44.0.0 Safari/537.36',
      setUserAgent(value) { this.userAgent = value },
      setPermissionRequestHandler(fn) { this.permissionRequest = fn },
      setPermissionCheckHandler(fn) { this.permissionCheck = fn },
      setDevicePermissionHandler(fn) { this.devicePermission = fn },
      setDisplayMediaRequestHandler(fn) { this.displayMedia = fn },
      webRequest: {
        onBeforeRequest(fn) { part.beforeRequest = fn },
      },
      async clearData() {
        this.clearDataCalls++
        this.cookies.clear()
        this.storage.clear()
      },
      async clearAuthCache() {
        this.clearAuthCacheCalls++
        this.authCache.clear()
      },
      checkRequest(url, resourceType) {
        if (!this.beforeRequest) return {cancel: false}
        let outcome = {cancel: false}
        this.beforeRequest({url, resourceType}, res => { outcome = res || {cancel: false} })
        return outcome
      },
    })
    return part
  }

  const session = {
    fromPartition(name, options) {
      if (!partitions.has(name)) partitions.set(name, createPartition(name, options))
      return partitions.get(name)
    },
  }

  const app = Object.assign(new EventEmitter(), {
    name: 'Azaris Community',
    isPackaged,
    setName(name) {
      assert.equal(this.pathRead, undefined, 'the name must be set before anything reads a folder')
      this.name = name
    },
    setAppUserModelId(id) { this.userModelId = id },
    getPath(kind) {
      this.pathRead = kind
      if (kind === 'userData') return userDataDir
      return userDataDir
    },
    getVersion: () => require(join(desktopDir, 'package.json')).version,
    isInApplicationsFolder: () => true,
    isReady: () => true,
    requestSingleInstanceLock: () => true,
    whenReady: () => ({then(fn) { fn() }}),
    isDefaultProtocolClient(scheme) {
      return scheme === ownScheme && registered
    },
    setAsDefaultProtocolClient(scheme) {
      protocolCalls.push(scheme)
      if (scheme === ownScheme && protocolRegisterSucceeds) {
        registered = true
        return true
      }
      return false
    },
    focus(opts) { focusCalls.push(opts ?? {}) },
    quit() {
      if (quitCalled) return
      quitCalled = true
      let off = false
      this.emit('before-quit', {preventDefault() { off = true }})
      if (off) quitCalled = false
      else this.emit('will-quit', {preventDefault() {}})
    },
  })

  class MockPage extends View {
    constructor(options) {
      super(options)
      this.session = options.webPreferences.session
      this.url = ''
      this.history = []
      this.messages = []
      this._windowOpenHandler = () => ({action: 'deny'})
      const self = this
      Object.assign(this.webContents, {
        userAgent: 'Electron/44',
        getUserAgent() { return this.userAgent },
        setUserAgent(value) { this.userAgent = value },
        mainFrame: {url: ''},
        getURL: () => self.url,
        send: (...args) => self.messages.push(args),
        setWindowOpenHandler: fn => { self._windowOpenHandler = fn },
        loadURL: url => self._load(url),
      })
    }

    requestPopup(url, referrer) {
      return this._windowOpenHandler({url, referrer})
    }

    requestSubresource(url, resourceType = 'xhr') {
      return this.session.checkRequest(url, resourceType)
    }

    _emitPreventable(eventName, details) {
      let prevented = false
      this.webContents.emit(eventName, {...details, preventDefault: () => { prevented = true }}, details.url)
      return prevented
    }

    // The app's own page, through the handler main.cjs registered on its session.
    async _loadAppPage(url) {
      const response = this.session.protocol.handlers.get('azaris-app')({method: 'GET', url})
      this.webContents.emit('did-start-loading')
      this.webContents.emit('did-finish-load')
      assert.equal((await response).status, 200)
    }

    async _load(rawUrl) {
      if (rawUrl.startsWith('azaris-app:')) {
        this.url = rawUrl
        this.webContents.mainFrame = {url: rawUrl}
        this.history.push(rawUrl)
        return this._loadAppPage(rawUrl)
      }
      return this._fetchAndCommit(rawUrl, false)
    }

    async navigate(rawUrl, {isMainFrame = true, initiator} = {}) {
      const eventName = isMainFrame ? 'will-navigate' : 'will-frame-navigate'
      const blocked = this._emitPreventable(eventName, {
        url: rawUrl,
        isMainFrame,
        initiator: initiator ?? this.webContents.mainFrame,
      })
      if (blocked) return {blocked: true}
      if (!isMainFrame) {
        const res = this.session.checkRequest(rawUrl, 'subFrame')
        return {blocked: !!res.cancel}
      }
      await this._fetchAndCommit(rawUrl, true)
      return {blocked: false, url: this.url}
    }

    async _fetchAndCommit(rawUrl, fromRenderer) {
      let current = rawUrl
      for (let hops = 0; hops < 8; hops++) {
        const check = this.session.checkRequest(current, 'mainFrame')
        if (check.cancel) {
          const err = Error('Blocked request')
          err.code = 'ERR_BLOCKED_BY_CLIENT'
          if (fromRenderer) return
          throw err
        }
        const reply = server ? server.handle(current, this.session) : {status: 200}
        if (reply.status === 302 && reply.location) {
          const blocked = this._emitPreventable('will-redirect', {
            url: reply.location,
            isMainFrame: true,
            initiator: this.webContents.mainFrame,
          })
          if (blocked) {
            const err = Error('Redirect prevented')
            err.code = 'ERR_ABORTED'
            if (fromRenderer) return
            throw err
          }
          current = reply.location
          continue
        }
        this.url = current
        this.webContents.mainFrame = {url: current}
        this.history.push(current)
        this.webContents.emit('did-navigate', {}, current)
        this.webContents.emit('did-finish-load')
        return
      }
      throw Error('Too many redirects')
    }

  }
  const pages = () => views.filter(view => !view.isDestroyed())

  const dialog = {
    async showMessageBox(...args) {
      const options = args.length === 2 ? args[1] : args[0]
      const source = args.length === 2 ? args[0] : null
      prompts.push({kind: 'async', source, options})
      const next = dialogQueue.shift()
      if (typeof next === 'function') return await next(options, source)
      if (next && typeof next.then === 'function') return await next
      return {response: next ?? (options.cancelId ?? 0)}
    },
    showMessageBoxSync(win, options) {
      prompts.push({kind: 'sync', source: win, options})
      const next = syncDialogQueue.shift()
      return typeof next === 'function' ? next(options, win) : (next ?? (options.cancelId ?? 0))
    },
    showErrorBox(title, content) {
      errors.push({title, content})
    },
  }

  const shell = {
    async openExternal(url) { external.push(url) },
    showItemInFolder() {},
  }

  const ipcMain = {
    handle(channel, fn) { ipcHandlers.set(channel, fn) },
    on() {},
    removeHandler(channel) { ipcHandlers.delete(channel) },
  }

  const protocol = {registerSchemesAsPrivileged(schemes) { assert.equal(schemes.length, 1) }}

  class Notification { static isSupported() { return false } }

  const Menu = {
    buildFromTemplate(template) { return template },
    setApplicationMenu(template) { menuTemplate = template },
  }

  const screen = {getAllDisplays: () => [{workArea: {x: 0, y: 0, width: 1920, height: 1080}}]}
  const systemPreferences = {getMediaAccessStatus: () => 'denied', askForMediaAccess: () => assert.fail('nothing asked for the microphone')}

  function queueDialog(...responses) { dialogQueue.push(...responses) }
  function queueSyncDialog(...responses) { syncDialogQueue.push(...responses) }

  function clickMenu(topLabel, itemLabel) {
    const top = menuTemplate?.find(item => item.label === topLabel)
    assert.ok(top, 'Menu not found: ' + topLabel)
    const entry = top.submenu?.find(item => item.label === itemLabel)
    assert.ok(entry?.click, 'Menu item not found: ' + topLabel + ' -> ' + itemLabel)
    entry.click()
  }

  return {
    electron: {app, BaseWindow, WebContentsView: MockPage, dialog, ipcMain, Menu, net: {fetch: exchangeCode}, Notification, protocol, screen, session, shell, systemPreferences},
    app,
    natives,
    pages,
    session,
    dialog,
    shell,
    partitions,
    external,
    prompts,
    errors,
    focusCalls,
    protocolCalls,
    ipcHandlers,
    queueDialog,
    queueSyncDialog,
    clickMenu,
    getMenu: () => menuTemplate,
    isQuitCalled: () => quitCalled,
    isProtocolRegistered: () => registered,
  }
}

// Boot the REAL apps/desktop/main.cjs wired to REAL apps/desktop/cloud.cjs
// and REAL apps/desktop/updater.cjs inside the isolated mock Electron harness.
function bootRealDesktop({
  platform = 'darwin',
  isPackaged = true,
  protocolRegistered = true,
  protocolRegisterSucceeds = true,
  userDataDir,
  server = createSyntheticCloudServer(),
  updaterHook,
  build = BETA_BUILD,
} = {}) {
  const stamp = stampFor(build, platform)
  const identity = stampedIdentity(platform, isPackaged ? stamp : undefined)
  const mock = createMockElectron({
    scheme: identity.scheme,
    platform,
    isPackaged,
    protocolRegistered,
    protocolRegisterSucceeds,
    userDataDir,
    server,
  })
  const services = {
    ...runtime,
    locate: async mode => ({port: runtime.ports[mode]}),
    findRunning: async () => null,
    versionOf: async () => require(join(desktopDir, 'package.json')).version,
    entrance: async (_mode, port) => runtime.origin(port) + '/',
    startReplay: () => ({ready: Promise.resolve(runtime.ports.replay), stop() {}}),
    computerMissing: async () => false, startMemory: async () => false,
    dockerAction: () => { throw Error('Unexpected Docker call in offline Cloud rehearsal') },
  }
  const fakeProcess = {
    ...process,
    platform,
    arch: 'arm64',
    resourcesPath: join(userDataDir, 'resources'),
  }
  const cloudModule = {createCloud}
  const wrappedUpdater = {
    ...updaterModule,
    createUpdater(deps) {
      if (updaterHook) updaterHook(deps)
      return updaterModule.createUpdater(deps)
    },
  }

  runInNewContext(readDesktop('main.cjs'), {
    process: fakeProcess,
    __dirname: desktopDir,
    console,
    AbortController,
    setTimeout,
    clearTimeout,
    URL,
    URLSearchParams,
    require(id) {
      if (id === 'electron') return mock.electron
      if (id === './runtime.cjs') return services
      if (id === join(desktopDir, 'cloud.cjs')) return cloudModule
      if (id === join(desktopDir, 'updater.cjs')) return wrappedUpdater
      // This rehearses the Cloud window every build has, without Mac access.
      if (id === join(desktopDir, 'mac-access.cjs')) {
        return {createMacAccess: deps => macAccess.createMacAccess({...deps, exists: () => false}),
          createLocalAccess: deps => macAccess.createLocalAccess({...deps, exists: () => false})}
      }
      if (id === join(desktopDir, 'package.json')) {
        return {...require(id), ...stamp}
      }
      return require(id)
    },
  })

  function activePicker() {
    return mock.pages().find(page => page.place === 'picker')
  }

  // Follow a real link from picker/index.html, resolved against the loaded picker page.
  function clickPickerLink(label) {
    const link = parsePickerLinks().find(l => l.label.startsWith(label))
    assert.ok(link, 'picker link not found: ' + label)
    const picker = activePicker()
    return picker.requestPopup(new URL(link.href, picker.url).href)
  }

  function openWorkspace(mode) {
    const picker = activePicker()
    assert.ok(picker, 'expected active picker window before opening workspace')
    return mock.ipcHandlers.get('community:open')(
      {sender: picker.webContents, senderFrame: picker.webContents.mainFrame},
      mode,
    )
  }

  function cloudWindow() {
    return mock.pages().find(page => page.place === 'cloud')
  }

  const workspace = mode => mock.pages().find(page => page.place === 'workspace' && page.session.name === 'persist:community-' + mode)

  function deliverCallback(rawUrl) {
    if (platform === 'darwin') {
      let prevented = false
      mock.app.emit('open-url', {preventDefault: () => { prevented = true }}, rawUrl)
      return {channel: 'open-url', prevented}
    }
    mock.app.emit('second-instance', {}, ['AzarisCommunity', rawUrl])
    return {channel: 'second-instance', prevented: null}
  }

  function assertNoLeakedSecrets() {
    const serialized = JSON.stringify({errors: mock.errors, prompts: mock.prompts.map(p => p.options)})
    assert.doesNotMatch(serialized, /rehearsal_token_|community_|token_hash|example\.invalid/)
  }

  // A callback from this build's sign-in page, on the link scheme this build registered.
  const callbackFor = (index, options) => makeCallback(stateFromExternal(mock.external[index]), {...options, scheme: identity.scheme})

  return {
    ...mock,
    identity,
    partition: identity.partitions[build.name],
    callbackFor,
    server,
    openWorkspace,
    clickPickerLink,
    cloudWindow,
    workspace,
    deliverCallback,
    assertNoLeakedSecrets,
    picker: activePicker,
  }
}

function withTempUserData(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'azaris-cloud-rehearsal-'))
  return Promise.resolve()
    .then(() => fn(dir))
    .finally(() => rmSync(dir, {recursive: true, force: true}))
}

// Scenario 1: macOS sign-in handoff via real picker/index.html link + open-url + /auth/continue + replay/expiry rejection
async function scenarioSigninHandoffMacOS(build) {
  const {origin} = build
  return withTempUserData(async userDataDir => {
    const d = bootRealDesktop({platform: 'darwin', isPackaged: true, protocolRegistered: true, userDataDir, build})
    const {partition, identity} = d
    assert.equal(d.app.name, identity.official ? 'Azaris' : 'Azaris Community')
    assert.equal(partition, identity.official ? 'persist:azaris-web' : 'persist:community-cloud-beta')
    assert.equal(d.partitions.has(partition), false, 'Cloud partition must stay lazy before action')

    assert.equal(d.clickPickerLink('Use Azaris Cloud (beta)').action, 'deny')
    await flush()

    const win = d.cloudWindow()
    assert.ok(win, 'Cloud window should open from the picker Cloud link')
    assert.equal(win.session.name, partition)
    assert.equal(win.session.userAgent, 'Mozilla/5.0 (KHTML, like Gecko) Chrome/152.0.0.0 Safari/537.36')
    assert.equal(win.options.webPreferences.preload, join(desktopDir, 'cloud-preload.cjs'))
    assert.equal(win.webContents.getURL(), origin + '/login?next=%2Fapp')

    // OAuth attempt intercepted -> opens this build's fixed /desktop/signin URL in system browser.
    const oauthAttempt = await win.navigate(googleAuth(origin))
    assert.equal(oauthAttempt.blocked, true)
    await flush()
    assert.equal(d.external.length, 1)
    assert.ok(d.external[0].startsWith(origin + '/desktop/signin?s='))
    assert.match(stateFromExternal(d.external[0]), identity.official ? /^p1_[A-Za-z0-9_-]{43}$/ : /^community_[A-Za-z0-9_-]{43}$/)

    // Deliver synthetic callback over macOS open-url.
    const cb = d.callbackFor(0)
    const delivery = d.deliverCallback(cb)
    assert.equal(delivery.prevented, true)
    await flush()

    assert.equal(d.focusCalls.some(c => c.steal === true), true, 'sign-in callback should focus app')
    assert.equal(win.webContents.getURL(), origin + '/auth/continue')
    assert.equal(win.session.cookies.has('az_cloud_session'), false, 'must not sign in before /auth/continue confirmation')

    // Clicking Cloud menu while on /auth/continue must not abandon confirmation.
    d.clickMenu('Cloud', 'Plans and billing…')
    await flush()
    assert.equal(win.webContents.getURL(), origin + '/auth/continue')

    // Confirm account on /auth/continue -> lands on /app with an isolated session cookie.
    await d.server.confirmContinue(win)
    await flush()
    assert.equal(win.webContents.getURL(), origin + '/app')
    assert.equal(win.session.cookies.get('az_cloud_session'), 'active:' + origin)

    // Web links open in the browser. A page on this computer opens nowhere.
    assert.equal(win.requestPopup('https://docs.example.invalid/guide').action, 'deny')
    assert.equal((await win.navigate('http://127.0.0.1:3212/')).blocked, true)
    assert.equal(win.requestPopup('http://localhost:3212/').action, 'deny')
    assert.deepEqual(d.external.splice(1), ['https://docs.example.invalid/guide'])
    assert.equal(win.requestPopup(origin + '/app/preview').action, 'allow')
    // Live view and voice use hosts the app does not know.
    assert.equal(win.requestSubresource('wss://view.example.invalid/live', 'webSocket').cancel, false)
    assert.equal(win.requestSubresource('http://127.0.0.1:3212/api/setup').cancel, true)

    // Replaying the completed callback via open-url must be ignored.
    const loadsBeforeReplay = win.history.length
    d.deliverCallback(cb)
    await flush()
    assert.equal(win.history.length, loadsBeforeReplay)
    assert.deepEqual(d.picker().messages, [], 'picker must never receive OAuth tokens')

    // Expired handoff (10 minutes, 15 in the official Mac app) via open-url must fail safely without signing in.
    await win.navigate(origin + '/login')
    await win.navigate(APPLE_AUTH)
    await flush()
    assert.equal(d.external.length, 2)
    const realNow = Date.now
    Date.now = () => realNow() + identity.signin.minutes * 60_000
    try {
      d.deliverCallback(d.callbackFor(1, {token: 'rehearsal_token_02'}))
      await flush()
    } finally {
      Date.now = realNow
    }
    assert.equal(d.errors.length, 1)
    assert.match(d.errors[0].title, /Could not continue signing in/)
    d.assertNoLeakedSecrets()
  })
}

// Scenario 2: Windows/Linux auto-registration + second-instance delivery + failed registration & unpackaged dev guards
async function scenarioCrossPlatformAndDevGuards(build) {
  const {origin, openLabel} = build
  return withTempUserData(async userDataDir => {
    // A: Packaged Windows/Linux registers protocol on first Cloud open and completes via second-instance.
    const winDesktop = bootRealDesktop({
      platform: 'win32',
      isPackaged: true,
      protocolRegistered: false,
      protocolRegisterSucceeds: true,
      userDataDir: join(userDataDir, 'win-ok'),
      build,
    })
    winDesktop.clickMenu('Cloud', openLabel)
    await flush()
    assert.deepEqual(winDesktop.protocolCalls, ['azaris-community'])
    assert.equal(winDesktop.isProtocolRegistered(), true)

    const win = winDesktop.cloudWindow()
    assert.equal(win.webContents.getURL(), origin + '/login?next=%2Fapp')
    await win.navigate(googleAuth(origin))
    await flush()
    assert.equal(winDesktop.external.length, 1)
    const cb = winDesktop.callbackFor(0)
    winDesktop.deliverCallback(cb)
    await flush()
    assert.equal(win.webContents.getURL(), origin + '/auth/continue')
    await winDesktop.server.confirmContinue(win)
    await flush()
    assert.equal(win.webContents.getURL(), origin + '/app')

    // B: Packaged non-macOS where protocol registration fails -> blocks browser handoff, email/password still works.
    const linuxFail = bootRealDesktop({
      platform: 'linux',
      isPackaged: true,
      protocolRegistered: false,
      protocolRegisterSucceeds: false,
      userDataDir: join(userDataDir, 'linux-unreg'),
      build,
    })
    linuxFail.clickMenu('Cloud', openLabel)
    await flush()
    assert.deepEqual(linuxFail.protocolCalls, ['azaris-community'])
    assert.equal(linuxFail.isProtocolRegistered(), false)
    await linuxFail.cloudWindow().navigate(googleAuth(origin))
    await flush()
    assert.deepEqual(linuxFail.external, [])
    assert.match(linuxFail.errors[0]?.title ?? '', /sign in through your browser/)
    await linuxFail.server.emailPasswordSignin(linuxFail.cloudWindow(), origin)
    assert.equal(linuxFail.cloudWindow().webContents.getURL(), origin + '/app')

    // C: Unpackaged development checkout ignores any stamp, opens production, never registers protocol and blocks browser handoff.
    const devDesktop = bootRealDesktop({
      platform: 'linux',
      isPackaged: false,
      protocolRegistered: false,
      protocolRegisterSucceeds: true,
      userDataDir: join(userDataDir, 'dev'),
      build,
    })
    devDesktop.clickMenu('Cloud', 'Open Azaris Cloud')
    await flush()
    assert.deepEqual(devDesktop.protocolCalls, [])
    await devDesktop.cloudWindow().navigate(googleAuth(PROD))
    await flush()
    assert.deepEqual(devDesktop.external, [])
    assert.match(devDesktop.errors[0]?.content ?? '', /runs from source/)
    await devDesktop.server.emailPasswordSignin(devDesktop.cloudWindow(), PROD)
    assert.equal(devDesktop.cloudWindow().webContents.getURL(), PROD + '/app')
    devDesktop.assertNoLeakedSecrets()
  })
}

// Scenario 3: Plan routing (upgrade vs signup), Stripe checkout non-interruption, cancellation & portal return
async function scenarioPlanRoutingAndCheckout(build) {
  const {origin, openLabel} = build
  return withTempUserData(async userDataDir => {
    const d = bootRealDesktop({platform: 'darwin', isPackaged: true, protocolRegistered: true, userDataDir, build})

    // Open Plans and billing from Cloud menu while logged out -> resumes /app/settings#plan once after /auth/continue.
    d.clickMenu('Cloud', 'Plans and billing…')
    await flush()
    const win = d.cloudWindow()
    assert.equal(win.webContents.getURL(), origin + '/login?next=%2Fapp%2Fsettings%23plan')

    await win.navigate(googleAuth(origin))
    await flush()
    d.deliverCallback(d.callbackFor(0))
    await flush()
    assert.equal(win.webContents.getURL(), origin + '/auth/continue')
    await d.server.confirmContinue(win)
    await flush()
    assert.equal(win.webContents.getURL(), origin + '/app/settings#plan')

    // Enter Stripe Checkout -> allowed top-level, Stripe/challenge subframes allowed, loopback blocked.
    const checkoutNav = await win.navigate(STRIPE_CHECKOUT)
    assert.equal(checkoutNav.blocked, false)
    assert.equal(win.webContents.getURL(), STRIPE_CHECKOUT)
    assert.equal(win.requestSubresource('https://js.stripe.com/v3', 'subFrame').cancel, false)
    assert.equal(win.requestSubresource('https://m.stripe.network/inner.html', 'subFrame').cancel, false)
    assert.equal(win.requestSubresource('https://challenges.cloudflare.com/turnstile', 'subFrame').cancel, false)
    assert.equal(win.requestSubresource('https://js.hcaptcha.com/1/api.js', 'script').cancel, false)
    assert.equal(win.requestSubresource('http://127.0.0.1:3211/api/status', 'xhr').cancel, true)
    assert.equal(win.requestSubresource('ws://127.0.0.1:3212/ws', 'webSocket').cancel, true)

    // Menu click during active Stripe Checkout must focus window without abandoning checkout.
    d.natives[0].focused = false
    d.clickMenu('Cloud', openLabel)
    await flush()
    assert.equal(win.webContents.getURL(), STRIPE_CHECKOUT)
    assert.equal(d.natives[0].focused, true)

    // Cancel checkout on Stripe -> returns to Cloud plans with plan unchanged.
    await win.navigate(origin + '/app/settings?checkout=canceled#plan')
    await flush()
    assert.equal(d.server.state.plans.get(origin), 'free')

    // Billing portal navigation and return.
    assert.equal((await win.navigate(STRIPE_PORTAL)).blocked, false)
    assert.equal(win.webContents.getURL(), STRIPE_PORTAL)
    await win.navigate(origin + '/app/settings#plan')
    assert.equal(win.webContents.getURL(), origin + '/app/settings#plan')

    // Clear session, then test signup intent -> lands on /app (must not redirect to #plan).
    d.queueDialog(1)
    d.clickMenu('Cloud', 'Clear Cloud sign-in on this computer…')
    await flush()
    assert.equal(d.cloudWindow(), undefined)

    d.clickMenu('Cloud', 'Create a Cloud account…')
    await flush()
    const signupWin = d.cloudWindow()
    assert.equal(signupWin.webContents.getURL(), origin + '/signup')
    await signupWin.navigate(googleAuth(origin))
    await flush()
    d.deliverCallback(d.callbackFor(1, {token: 'rehearsal_token_03'}))
    await flush()
    await d.server.confirmContinue(signupWin)
    await flush()
    assert.equal(signupWin.webContents.getURL(), origin + '/app')
    d.assertNoLeakedSecrets()
  })
}

// Scenario 4: All cancellation surfaces (workspace confirm, destroyed source, mid-OAuth, /auth/continue, draft clear, updater)
async function scenarioCancellationSurfaces(build) {
  const {origin, openLabel} = build
  return withTempUserData(async userDataDir => {
    let updaterDeps
    const d = bootRealDesktop({
      platform: 'darwin',
      isPackaged: true,
      protocolRegistered: true,
      userDataDir,
      build,
      updaterHook(deps) { updaterDeps = deps },
    })
    const {partition} = d
    await d.openWorkspace('live')
    const liveWin = d.workspace('live')
    assert.ok(liveWin)
    const liveBase = runtime.origin(runtime.ports.live)

    // 1. User cancels workspace Cloud confirmation -> Cloud is never instantiated.
    d.queueDialog(1)
    assert.equal(liveWin.requestPopup(liveBase + '/__azaris/cloud/upgrade').action, 'deny')
    await flush()
    assert.equal(d.prompts.at(-1).options.buttons[0], 'View plans')
    assert.equal(d.cloudWindow(), undefined)
    assert.equal(d.partitions.has(partition), false)

    // 2. Concurrent Cloud prompt ignored while dialog pending; destroyed source aborts open.
    const gate = deferred()
    d.queueDialog(gate.promise)
    liveWin.requestPopup(liveBase + '/__azaris/cloud/signup')
    await tick()
    d.clickMenu('Cloud', openLabel) // ignored while askingAboutCloud === true
    liveWin.end()
    gate.resolve({response: 0})
    await flush()
    assert.equal(d.cloudWindow(), undefined, 'destroyed source workspace must abort Cloud open')

    // 3. The welcome screen is back. Reopen Live, start a Cloud upgrade, and give up mid-OAuth: its page goes away.
    assert.equal(d.picker().visible, true, 'the welcome screen takes the place of a workspace that is gone')
    await d.openWorkspace('live')
    const liveWin2 = d.workspace('live')
    d.queueDialog(0)
    liveWin2.requestPopup(liveBase + '/__azaris/cloud/upgrade')
    await flush()
    const win1 = d.cloudWindow()
    await win1.navigate(googleAuth(origin))
    await flush()
    win1.end()
    await flush()
    assert.equal(liveWin2.visible, true)
    d.deliverCallback(d.callbackFor(0))
    await flush()
    assert.equal(d.cloudWindow(), undefined)

    // 4. Cancel at /auth/continue -> no session cookie, resumePath cleared so later password login stays on /app.
    d.clickMenu('Cloud', 'Plans and billing…')
    await flush()
    const win2 = d.cloudWindow()
    await win2.navigate(googleAuth(origin))
    await flush()
    d.deliverCallback(d.callbackFor(1, {token: 'rehearsal_token_04'}))
    await flush()
    assert.equal(win2.webContents.getURL(), origin + '/auth/continue')
    await d.server.cancelContinue(win2)
    await flush()
    assert.equal(win2.webContents.getURL(), origin + '/login?canceled=1')
    assert.equal(win2.session.cookies.has('az_cloud_session'), false)
    await d.server.emailPasswordSignin(win2, origin)
    await flush()
    assert.equal(win2.webContents.getURL(), origin + '/app', 'canceled /auth/continue must not auto-resume #plan')

    // 5. An update restart never interrupts a browser sign-in, and unsaved Cloud work can call it off.
    await win2.navigate(googleAuth(origin))
    d.queueDialog(0)
    assert.equal(await updaterDeps.closeWorkspaces(), false)
    assert.match(d.prompts.at(-1).options.message, /Finish in Cloud before updating/)
    await win2.navigate(origin + '/app')
    win2.dirty = true
    d.queueSyncDialog(0) // Keep editing
    assert.equal(await updaterDeps.closeWorkspaces(), false)
    assert.equal(await updaterDeps.closeWorkspaces({quiet: true}), false, 'a quiet restart asks nobody and keeps the work')
    assert.equal(win2.isDestroyed(), false)
    assert.equal(liveWin2.isDestroyed(), false)

    // 6. Clear Cloud cancellation: cancel confirm dialog -> then Keep editing on dirty draft -> then Discard changes.
    win2.dirty = true
    d.queueDialog(0) // Cancel Clear Cloud dialog
    d.clickMenu('Cloud', 'Clear Cloud sign-in on this computer…')
    await flush()
    assert.equal(win2.isDestroyed(), false)
    assert.equal(win2.session.cookies.get('az_cloud_session'), 'active:' + origin)

    d.queueDialog(1) // Confirm Clear Cloud
    d.queueSyncDialog(0) // Keep editing on unsaved Cloud draft
    d.clickMenu('Cloud', 'Clear Cloud sign-in on this computer…')
    await flush()
    assert.equal(win2.isDestroyed(), false)
    assert.equal(win2.session.cookies.get('az_cloud_session'), 'active:' + origin)
    assert.equal(win2.session.clearDataCalls, 0)

    d.queueDialog(1) // Confirm Clear Cloud
    d.queueSyncDialog(1) // Discard changes
    d.clickMenu('Cloud', 'Clear Cloud sign-in on this computer…')
    await flush()
    assert.equal(win2.isDestroyed(), true)
    assert.equal(win2.session.clearDataCalls, 1)
    assert.equal(win2.session.clearAuthCacheCalls, 1)
    assert.equal(win2.session.cookies.size, 0)
    assert.equal(win2.session.storage.size, 0)
    assert.equal(liveWin2.visible, true, 'the workspace Cloud had replaced comes back')
    assert.equal(d.isQuitCalled(), false)

    // Now that Cloud is closed, update restart can close local workspaces cleanly.
    const canRestartAfterClose = await updaterDeps.closeWorkspaces()
    assert.equal(canRestartAfterClose, true)
    assert.equal(liveWin2.isDestroyed(), true)
    d.assertNoLeakedSecrets()
  })
}

// Scenario 5: Profile import review, local workspace & disk preservation, and Cloud window lifecycle
async function scenarioProfileImportAndLocalPreservation() {
  return withTempUserData(async userDataDir => {
    const localStateDir = join(userDataDir, 'local')
    mkdirSync(localStateDir, {recursive: true})
    const memoryEnv = join(localStateDir, 'memory.env')
    const agentNote = join(localStateDir, 'fictional-agent.json')
    writeFileSync(memoryEnv, 'AZARIS_REHEARSAL_MARKER=local_unchanged\n', 'utf8')
    writeFileSync(agentNote, JSON.stringify({name: 'Cedar', role: 'Synthetic fixture'}) + '\n', 'utf8')
    const beforeDigests = [sha256File(memoryEnv), sha256File(agentNote)]

    const d = bootRealDesktop({platform: 'linux', isPackaged: true, protocolRegistered: true, userDataDir})
    await d.openWorkspace('local')
    await d.openWorkspace('live')
    const localWin = d.workspace('local')
    const liveWin = d.workspace('live')
    localWin.session.cookies.set('local_workspace_cookie', 'keep_local')
    localWin.session.storage.set('chats', '["fictional local chat"]')
    liveWin.session.cookies.set('live_workspace_cookie', 'keep_live')
    liveWin.session.storage.set('agent_profile', 'Cedar')

    // Trigger beta profile import from Live workspace -> confirm -> sign in -> resumes /app/import-community once.
    const liveBase = runtime.origin(runtime.ports.live)
    d.queueDialog(0)
    assert.equal(liveWin.requestPopup(liveBase + '/__azaris/cloud/import').action, 'deny')
    await flush()
    assert.match(d.prompts.at(-1).options.detail, /Nothing is sent by opening Cloud/)

    const cloudWin = d.cloudWindow()
    assert.equal(cloudWin.webContents.getURL(), BETA + '/login?next=%2Fapp%2Fimport-community')
    await cloudWin.navigate(GOOGLE_AUTH)
    await flush()
    d.deliverCallback(d.callbackFor(0, {token: 'rehearsal_token_05'}))
    await flush()
    await d.server.confirmContinue(cloudWin)
    await flush()
    assert.equal(cloudWin.webContents.getURL(), BETA + '/app/import-community')

    // Cloud window has no access to local workspace servers or files.
    for (const blockedUrl of [
      'http://127.0.0.1:3211/api/agents',
      'http://127.0.0.1:3212/api/setup',
      'http://127.0.0.1:3214/api/status',
      'ws://localhost:3211/ws',
      'file://' + memoryEnv,
    ]) {
      assert.equal(cloudWin.requestSubresource(blockedUrl, 'xhr').cancel, true, blockedUrl)
    }

    // Clear Cloud sign-in -> wipes ONLY persist:community-cloud-beta; Local & Live sessions stay untouched.
    d.queueDialog(1)
    d.clickMenu('Cloud', 'Clear Cloud sign-in on this computer…')
    await flush()
    assert.equal(d.partitions.get('persist:community-cloud-beta').cookies.size, 0)
    assert.equal(d.partitions.get('persist:community-local').clearDataCalls, 0)
    assert.equal(d.partitions.get('persist:community-live').clearDataCalls, 0)
    assert.equal(localWin.session.cookies.get('local_workspace_cookie'), 'keep_local')
    assert.equal(localWin.session.storage.get('chats'), '["fictional local chat"]')
    assert.equal(liveWin.session.cookies.get('live_workspace_cookie'), 'keep_live')
    assert.equal(liveWin.session.storage.get('agent_profile'), 'Cedar')
    assert.equal(liveWin.visible, true)
    assert.equal(localWin.isDestroyed(), false)

    // Reopen Cloud and go back and forth: one window, and each page as it was left.
    d.clickMenu('Cloud', 'Open Azaris Cloud (beta)')
    await flush()
    const again = d.cloudWindow(), loads = liveWin.history.length
    d.clickMenu('Cloud', 'Use Azaris on This Computer')
    await flush()
    assert.deepEqual([liveWin.visible, again.visible, liveWin.history.length], [true, false, loads])
    d.clickMenu('Cloud', 'Open Azaris Cloud (beta)')
    await flush()
    assert.equal(d.natives.length, 1)
    // Closing it quits here, unless a page the owner can't see keeps unsaved work.
    localWin.dirty = true
    d.queueSyncDialog(0) // Keep editing
    d.natives[0].close()
    await flush()
    assert.deepEqual([d.isQuitCalled(), localWin.visible, d.prompts.at(-1).kind], [false, true, 'sync'])
    d.queueSyncDialog(1) // Discard changes
    d.natives[0].close()
    await flush()
    assert.deepEqual([d.isQuitCalled(), d.pages().length, d.natives[0].isDestroyed()], [true, 0, true])

    const afterDigests = [sha256File(memoryEnv), sha256File(agentNote)]
    assert.deepEqual(afterDigests, beforeDigests, 'local userData files must stay byte-for-byte unchanged')
    d.assertNoLeakedSecrets()
  })
}

// Scenario 5, production build: import is refused with an explanation and local data is untouched
async function scenarioProductionImportUnavailable() {
  return withTempUserData(async userDataDir => {
    const exported = join(userDataDir, 'azaris-agent.json')
    writeFileSync(exported, JSON.stringify({name: 'Cedar'}) + '\n', 'utf8')
    const before = sha256File(exported)
    const d = bootRealDesktop({platform: 'darwin', isPackaged: true, protocolRegistered: true, userDataDir, build: PROD_BUILD})
    await d.openWorkspace('live')
    const liveWin = d.workspace('live')
    const link = runtime.origin(runtime.ports.live) + '/__azaris/cloud/'

    d.queueDialog(0)
    assert.equal(liveWin.requestPopup(link + 'import').action, 'deny')
    await flush()
    assert.equal(d.prompts.length, 1)
    assert.match(d.prompts[0].options.message, /Profile import isn’t available/)
    assert.equal(d.prompts[0].source, d.natives[0])
    assert.equal(d.cloudWindow(), undefined)
    assert.equal(d.partitions.has(d.partition), false)
    assert.deepEqual(d.external, [])
    assert.deepEqual(d.errors, [])
    assert.deepEqual(d.server.state.requests.filter(r => !r.url.startsWith(runtime.origin(runtime.ports.live))), [])

    // The other Cloud actions still work, on production only.
    d.queueDialog(0)
    liveWin.requestPopup(link + 'signin')
    await flush()
    assert.equal(d.prompts.at(-1).options.message, 'Open Azaris Cloud?')
    assert.equal(d.cloudWindow().webContents.getURL(), PROD + '/login?next=%2Fapp')
    assert.equal(d.server.state.requests.some(r => r.url.startsWith(BETA)), false)
    assert.equal(sha256File(exported), before)
  })
}

// Scenario 6: Beta vs Production isolation (picker browser link, separate partitions, cross-origin blocks, import gating)
async function scenarioBetaVsProdIsolation() {
  return withTempUserData(async userDataDir => {
    // Part A: The picker's only web address is the Docker download. It never starts in-app Cloud.
    const browserLink = parsePickerLinks().find(l => l.href.startsWith('https:'))
    assert.equal(browserLink?.href, 'https://www.docker.com/products/docker-desktop/')

    const d = bootRealDesktop({platform: 'darwin', isPackaged: true, protocolRegistered: true, userDataDir})
    assert.equal(d.picker().requestPopup(browserLink.href).action, 'deny')
    await flush()
    assert.deepEqual(d.external, [browserLink.href])
    assert.equal(d.cloudWindow(), undefined, 'the Docker link must not open an in-app Cloud window')
    assert.equal(d.partitions.has('persist:community-cloud-prod'), false)

    // Part B: Exercise beta and prod createCloud instances side-by-side on the same isolated session store.
    const server = createSyntheticCloudServer()
    const mock = createMockElectron({platform: 'darwin', isPackaged: true, protocolRegistered: true, userDataDir, server})
    const inWindow = () => {
      const {BaseWindow, WebContentsView} = mock.electron
      const one = createOneWindow({WebContentsView, create: () => new BaseWindow({})})
      return {createPage: options => one.page('cloud', options), present: one.show}
    }
    const betaCloud = createCloud({
      app: mock.app, ...inWindow(), session: mock.session,
      shell: mock.shell, dialog: mock.dialog, systemPreferences: mock.electron.systemPreferences, identity: community, origin: BETA, request: exchangeCode,
    })
    const prodCloud = createCloud({
      app: mock.app, ...inWindow(), session: mock.session,
      shell: mock.shell, dialog: mock.dialog, systemPreferences: mock.electron.systemPreferences, identity: community, origin: PROD, request: exchangeCode,
    })

    // Sign into beta and populate beta session state.
    assert.equal(await betaCloud.open('import'), true)
    const betaWin = mock.pages().find(w => w.session.name === 'persist:community-cloud-beta')
    await betaWin.navigate(GOOGLE_AUTH)
    await flush()
    assert.ok(mock.external[0].startsWith(BETA + '/desktop/signin?s='))
    assert.equal(betaCloud.handleLink(makeCallback(stateFromExternal(mock.external[0]), {token: 'rehearsal_beta_01'})), true)
    await flush()
    await server.confirmContinue(betaWin)
    await flush()
    assert.equal(betaWin.webContents.getURL(), BETA + '/app/import-community')
    assert.equal(betaWin.session.cookies.get('az_cloud_session'), 'active:' + BETA)

    // Production rejects import and starts clean with zero beta cookies.
    assert.equal(await prodCloud.open('import'), false)
    assert.equal(await prodCloud.open('upgrade'), true)
    const prodWin = mock.pages().find(w => w.session.name === 'persist:community-cloud-prod')
    assert.ok(prodWin)
    assert.equal(prodWin.session.cookies.size, 0, 'production partition must start clean without beta cookies')
    assert.equal(prodWin.webContents.getURL(), PROD + '/login?next=%2Fapp%2Fsettings%23plan')

    // Neither window can show the other's pages. Such a link opens in the browser.
    assert.equal(betaWin.requestSubresource(PROD + '/app', 'mainFrame').cancel, true)
    assert.equal(prodWin.requestSubresource(BETA + '/app', 'mainFrame').cancel, true)
    assert.equal((await betaWin.navigate(PROD + '/app')).blocked, true)
    assert.equal((await prodWin.navigate(BETA + '/app')).blocked, true)
    assert.deepEqual(mock.external.splice(1), [PROD + '/app', BETA + '/app'])

    // Sign into production via prod handoff; beta handoff cannot cross over.
    await prodWin.navigate(GOOGLE_AUTH.replace(BETA, PROD))
    await flush()
    assert.ok(mock.external[1].startsWith(PROD + '/desktop/signin?s='))
    const prodState = stateFromExternal(mock.external[1])
    const prodCb = makeCallback(prodState, {token: 'rehearsal_prod_01'})
    assert.equal(betaCloud.handleLink(prodCb), false, 'beta must reject prod handoff')
    assert.equal(prodCloud.handleLink(prodCb), true)
    await flush()
    await server.confirmContinue(prodWin)
    await flush()
    assert.equal(prodWin.webContents.getURL(), PROD + '/app/settings#plan')
    assert.equal(prodWin.session.cookies.get('az_cloud_session'), 'active:' + PROD)

    // Clearing beta leaves production cookies and storage completely intact.
    mock.queueDialog(1)
    assert.equal(await betaCloud.closeSession(), true)
    assert.equal(mock.partitions.get('persist:community-cloud-beta').cookies.size, 0)
    assert.equal(mock.partitions.get('persist:community-cloud-prod').cookies.get('az_cloud_session'), 'active:' + PROD)
    assert.equal(prodWin.isDestroyed(), false)

    prodCloud.dispose()
    betaCloud.dispose()
  })
}

const both = (id, label, run) => [BETA_BUILD, PROD_BUILD].map(build => ({
  id: id + '-' + build.name, label: label + ' (' + build.name + ' build)', run: () => run(build),
}))

const SCENARIOS = [
  ...both('sign-in-handoff-macos', 'macOS picker sign-in handoff, /auth/continue, replay and expiry rejection', scenarioSigninHandoffMacOS),
  ...both('sign-in-handoff-win-linux-and-dev', 'Windows/Linux protocol registration, second-instance handoff and dev guard', scenarioCrossPlatformAndDevGuards),
  ...both('plan-routing-checkout-and-cancellation', 'Plan routing resume, Stripe checkout non-interruption, cancellation and signup', scenarioPlanRoutingAndCheckout),
  ...both('cancellation-surfaces-and-update-guard', 'Workspace cancel, mid-OAuth/continue cancel, draft clear cancel and update guard', scenarioCancellationSurfaces),
  {id: 'profile-import-and-local-preservation-beta', label: 'Beta profile import review, local session/disk preservation and window lifecycle', run: scenarioProfileImportAndLocalPreservation},
  {id: 'profile-import-unavailable-production', label: 'Production build explains that import is unavailable, sends nothing and keeps local data', run: scenarioProductionImportUnavailable},
  {id: 'beta-vs-prod-isolation', label: 'Beta vs production partition, origin, handoff, import and clearing isolation', run: scenarioBetaVsProdIsolation},
]

const LIMITATIONS = [
  'Runs against an in-memory mock Electron harness and synthetic hosted/OAuth/Stripe responses; does not launch the packaged Electron binary or native OS protocol handlers.',
  'Does not exercise live beta.azaris.ai or azaris.ai HTTP endpoints, real Supabase/Google/Apple OAuth, real Stripe test-mode payment challenges, or real agent creation.',
  'The production build is simulated by applying the release packaging stamp to the real main.cjs. The synthetic server accepts Community browser sign-in on both hosts; whether hosted production does depends on its own feature flag.',
  'Packaged OS checks (macOS open-url Info.plist, Windows/Linux scheme registration, real notarization/signing, and hosted test-mode billing) still require the manual release checks in docs/release.md.',
]

async function runRehearsal() {
  const results = []
  for (const scenario of SCENARIOS) {
    const start = Date.now()
    await scenario.run()
    results.push({id: scenario.id, label: scenario.label, status: 'pass', durationMs: Date.now() - start})
  }
  return {ok: true, scenarios: results, limitations: LIMITATIONS}
}

module.exports = {
  SCENARIOS,
  LIMITATIONS,
  createSyntheticCloudServer,
  createMockElectron,
  bootRealDesktop,
  runRehearsal,
}

if (require.main === module) {
  runRehearsal()
    .then(report => {
      if (process.argv.includes('--json')) {
        console.log(JSON.stringify(report, null, 2))
        return
      }
      for (const s of report.scenarios) {
        console.log(`PASS [${s.id}] ${s.label} (${s.durationMs}ms)`)
      }
      console.log(`\nOffline desktop Cloud rehearsal passed (${report.scenarios.length}/${report.scenarios.length} scenarios, no external network or credentials).`)
      console.log('\nKnown offline limitations:')
      for (const note of report.limitations) console.log(`- ${note}`)
    })
    .catch(err => {
      console.error('Offline desktop Cloud rehearsal failed:')
      console.error(err)
      process.exitCode = 1
    })
}
