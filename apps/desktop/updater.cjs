// App updates for official Azaris Mac releases only.
//
// Updates run only when every one of these holds, otherwise nothing here
// touches the network or even loads electron-updater:
//   - app.isPackaged, with a regular or nightly version (see versions.cjs)
//   - macOS on arm64 or x64
//   - the packaged stamp makes this the official Mac app (see identity.cjs)
//   - electron-builder's app-update.yml names the official feed
// Automatic checks start only once a Local, Live or Cloud window opens or Mac
// access starts, so a Replay-only session stays offline. The owner can turn
// them off; "Check for Updates…" always works on an official build.
//
// Nightly updates are the owner's choice in the app menu. They come from their
// own feed and are ordinary official builds, versioned 0.9.0-nightly.41. That
// comes before 0.9.0, so going back to regular updates means keeping this
// version until that release is out.
//
// A downloaded update waits for the owner: a notification and a button in the
// sidebar say it is ready. Restarting closes the windows one by one first so
// each page can keep unsaved drafts. Only with Mac access on does the app
// restart by itself, when nobody is at the Mac: it never quits there, so it
// would never update otherwise (mac/src/hosting/idleInstall.ts).
'use strict'
const {readFileSync, writeFileSync, mkdirSync} = require('node:fs')
const {join, dirname} = require('node:path')
const {stampedIdentity} = require('./identity.cjs')
const {parseVersion} = require('./versions.cjs')

const {feed:FEED, nightlyFeed:NIGHTLY_FEED} = stampedIdentity('darwin',{azarisOfficialRelease:true})
const ARCHES = ['arm64','x64']
const FIRST_CHECK_MS = 60_000
const EVERY_MS = 30 * 60_000
const STALE_MS = 10 * 60_000 // coming back to the app checks again after this
const NIGHTLY_EVERY_MS = 5 * 60_000
const NIGHTLY_STALE_MS = 60_000
const PREFS_FILE = 'updates.json'
// The name earlier versions gave it, so their answer still counts.
const MOVE_DECLINED_FILE = 'move-to-applications-declined'
const ONLINE_MODES = ['local','live','cloud']

const trimSlash = url => String(url ?? '').replace(/\/+$/,'')

// app-update.yml is a flat key: value file written by electron-builder.
function parseFeedConfig(text) {
  const config = {}
  for (const line of String(text).split(/\r?\n/)) {
    const match = /^([A-Za-z][\w-]*):\s*(.*?)\s*$/.exec(line)
    if (match) config[match[1]] = match[2].replace(/^(['"])(.*)\1$/,'$2')
  }
  return config
}

/** Why updates are off for this copy, or the feed it may use. */
// Fields are read in order and only as needed (callers may pass getters).
function eligibility(input) {
  if (input.isPackaged !== true) return {ok:false, reason:'development'}
  if (input.platform !== 'darwin') return {ok:false, reason:'platform'}
  if (!ARCHES.includes(input.arch)) return {ok:false, reason:'arch'}
  if (!parseVersion(input.version)) return {ok:false, reason:'version'}
  if (!stampedIdentity(input.platform,input.pkg).feed) return {ok:false, reason:'unofficial'}
  const text = input.feedConfigText
  if (text == null) return {ok:false, reason:'feed-missing'}
  const config = parseFeedConfig(text)
  if (config.provider !== 'generic' || trimSlash(config.url) !== FEED) return {ok:false, reason:'feed-mismatch'}
  return {ok:true, feed:FEED}
}

const REASONS = {
  development:'Updates are only available in packaged releases.',
  platform:'Automatic updates are only available on Mac. Download new versions from azaris.ai.',
  arch:'Automatic updates are not available for this Mac.',
  version:'This is a preview build. Install a stable release to receive updates.',
  unofficial:'This build has no automatic updates. Install a newer build manually.',
  'feed-missing':'This build has no update feed.',
  'feed-mismatch':'This build has no update feed.',
}

function menuLabel(state) {
  switch (state.kind) {
    case 'ready': return {label:'Restart to Update to '+state.version+'…', enabled:true, action:'install'}
    case 'downloading': return {label:'Downloading '+state.version+(state.percent == null ? '' : ' ('+state.percent+'%)')+'…', enabled:false}
    case 'checking': return {label:'Checking for Updates…', enabled:false}
    default: return {label:'Check for Updates…', enabled:true, action:'check'}
  }
}

/** What the Cloud page is told, for its own update card. */
function updateView(state) {
  if (state.kind === 'downloading') return {kind:'downloading', version:state.version, percent:state.percent}
  return state.kind === 'ready' ? {kind:'ready', version:state.version} : {kind:state.kind}
}

const errorMessage = err => String(err?.message ?? err ?? 'Unknown error').split('\n')[0].slice(0,300)

function readOptional(read, path) {
  try { return read(path) } catch { return undefined }
}

function createUpdater(deps) {
  const d = {
    readText:path => readFileSync(path,'utf8'),
    writeText:(path,text) => { mkdirSync(dirname(path),{recursive:true}); writeFileSync(path,text) },
    loadUpdater:() => require('electron-updater').autoUpdater,
    loadPackage:() => require('./package.json'),
    timers:{setTimeout, clearTimeout, setInterval, clearInterval},
    log:message => console.log(message),
    now:() => Date.now(),
    onChange:() => {},
    onReady:() => {},
    hasOnlineWorkspace:() => false,
    // {quiet} asks nobody anything, and false means a page kept its work.
    closeWorkspaces:async () => true,
    // Something the owner started would stop. False to wait.
    confirmRestart:async () => true,
    afterInstallFailed:() => {},
    ...deps,
  }
  const {app, dialog, timers} = d
  const isPackaged = app?.isPackaged === true
  const status = eligibility({
    isPackaged, platform:d.platform, arch:d.arch,
    // Nothing below is read unless the cheaper checks already passed.
    get version() { return app.getVersion() },
    get pkg() { return readOptional(d.loadPackage) },
    get feedConfigText() { return d.resourcesPath ? readOptional(d.readText,join(d.resourcesPath,'app-update.yml')) : undefined },
  })
  const declinedPath = d.userDataDir ? join(d.userDataDir,MOVE_DECLINED_FILE) : undefined
  const prefsPath = d.userDataDir ? join(d.userDataDir,PREFS_FILE) : undefined

  let state = {kind:'idle'}
  let updater, loadFailed = false
  let manual = false, prompting = false, installing = false, choosing = false
  let announced
  let firstTimer, everyTimer
  let readyAt = null, lastCheck = 0
  let looking = null // The last check, for what it is still downloading.
  const prefs = status.ok ? readPrefs() : {}
  let automatic = status.ok && prefs.automatic !== false
  let nightly = status.ok && prefs.nightly === true

  function readPrefs() {
    const text = prefsPath && readOptional(d.readText,prefsPath)
    try { return JSON.parse(text) ?? {} } catch { return {} }
  }
  function savePrefs() {
    try { d.writeText(prefsPath,JSON.stringify({automatic, ...(nightly && {nightly})})+'\n') }
    catch (err) { d.log('update: could not save preference, '+errorMessage(err)) }
  }
  const set = next => { state = next; d.onChange(state) }
  const info = (message, detail) => dialog.showMessageBox({type:'info', message, detail, buttons:['OK']})

  // Pin the verified feed, or its nightly one, so nothing else can redirect it.
  function pinFeed() {
    updater?.setFeedURL({provider:'generic', url:nightly ? NIGHTLY_FEED : status.feed, channel:'latest'})
  }

  function load() {
    if (updater || loadFailed) return updater
    try {
      updater = d.loadUpdater()
      if (!updater) throw Error('electron-updater did not load')
    } catch (err) {
      loadFailed = true
      updater = undefined
      d.log('update: unavailable, '+errorMessage(err))
      return undefined
    }
    pinFeed()
    updater.autoDownload = true
    updater.autoInstallOnAppQuit = true
    updater.allowDowngrade = false
    updater.allowPrerelease = false
    updater.requestHeaders = {'Cache-Control':'no-cache'}
    updater.logger = {
      info:m => d.log('update: '+errorMessage(m)),
      warn:m => d.log('update warning: '+errorMessage(m)),
      error:m => d.log('update error: '+errorMessage(m)),
      debug:() => {},
    }
    updater.on('checking-for-update',() => { if (state.kind === 'idle' || state.kind === 'error') set({kind:'checking'}) })
    updater.on('update-available',info => set({kind:'downloading', version:String(info?.version ?? ''), percent:null}))
    updater.on('download-progress',progress => {
      if (state.kind !== 'downloading' || typeof progress?.percent !== 'number') return
      const percent = Math.max(0,Math.min(100,Math.round(progress.percent)))
      if (percent !== state.percent) set({...state, percent})
    })
    updater.on('update-not-available',() => {
      if (state.kind === 'checking') set({kind:'idle'})
      if (manual) void info("You're up to date",'Azaris '+app.getVersion()+' is the newest version.')
      manual = false
    })
    updater.on('update-downloaded',info => {
      manual = false
      const version = String(info?.version ?? '')
      readyAt ??= d.now()
      set({kind:'ready', version})
      if (announced !== version) {
        announced = version
        d.onReady(version)
      }
    })
    updater.on('error',err => {
      d.log('update error: '+errorMessage(err))
      const wasManual = manual
      manual = false
      if (state.kind === 'ready') return // a waiting download stays installable
      set({kind:'error', message:errorMessage(err)})
      if (wasManual) void dialog.showMessageBox({type:'warning', message:"Couldn't check for updates",
        detail:'Check your internet connection and try again.\n\n'+errorMessage(err), buttons:['OK']})
    })
    return updater
  }

  function updatable() {
    try { return typeof app.isInApplicationsFolder !== 'function' || app.isInApplicationsFolder() }
    catch { return true }
  }

  async function check({manual:asked = false} = {}) {
    if (!status.ok) {
      if (asked) await info('Updates are not available', REASONS[status.reason])
      return
    }
    if (state.kind === 'ready') { if (asked) await promptRestart(); return }
    if (state.kind === 'downloading') {
      if (asked) await info('Downloading Azaris '+state.version,'You can keep working. The app restarts only when you say so.')
      return
    }
    if (state.kind === 'checking') return
    if (!updatable()) {
      d.log('update: skipped, the app is not in Applications')
      if (asked) await offerMove()
      return
    }
    const u = load()
    if (!u) {
      if (asked) await info('Updates are not available','This build cannot check for updates.')
      return
    }
    manual = asked
    lastCheck = d.now()
    try {
      looking = u.checkForUpdates()
      const result = await looking
      void result?.downloadPromise?.catch?.(err => d.log('update download failed: '+errorMessage(err)))
    } catch (err) {
      // The 'error' event usually reports this already.
      d.log('update check failed: '+errorMessage(err))
      if (manual) {
        manual = false
        if (state.kind !== 'ready') set({kind:'error', message:errorMessage(err)})
        await dialog.showMessageBox({type:'warning', message:"Couldn't check for updates",
          detail:'Check your internet connection and try again.\n\n'+errorMessage(err), buttons:['OK']})
      }
    }
  }

  // macOS can't replace an app that runs from a disk image or Downloads.
  async function offerMove({canStop = false} = {}) {
    const {response, checkboxChecked} = await dialog.showMessageBox({type:'question', message:'Move Azaris to Applications?',
      detail:'Azaris can only update itself from the Applications folder. It opens again from there.',
      buttons:['Move to Applications','Not Now'], defaultId:0, cancelId:1, ...(canStop && {checkboxLabel:'Don’t ask again'})})
    if (response !== 0) {
      if (canStop && checkboxChecked) try { d.writeText(declinedPath,'') } catch {} // Asks again next time.
      return
    }
    try { app.moveToApplicationsFolder() } catch (err) {
      d.log('update: could not move the app, '+errorMessage(err))
      await info('Could not move Azaris','Drag Azaris into Applications in Finder, then open it from there.')
    }
  }

  async function promptRestart() {
    if (state.kind !== 'ready' || prompting || installing) return
    prompting = true
    try {
      const {response} = await dialog.showMessageBox({
        type:'info', message:'Azaris '+state.version+' is ready to install',
        detail:'Restarting closes your Azaris windows. Each one asks about unsaved changes first, and you can cancel. '+
          'Your workspaces, sign-ins and running services are kept.\n\nIf you choose Later, the update installs the next time you quit.',
        buttons:['Restart to Update','Later'], defaultId:0, cancelId:1,
      })
      if (response === 0) await install()
    } finally { prompting = false }
  }

  async function install({quiet = false} = {}) {
    if (state.kind !== 'ready' || installing || !updater) return false
    installing = true
    let closed = false
    try {
      closed = (quiet || await d.confirmRestart()) && await d.closeWorkspaces({quiet})
      if (!closed) {
        d.log('update: restart cancelled, the owner or a page is not ready')
        installing = false
        return false
      }
      // isSilent=false, isForceRunAfter=true: reopen once installed.
      updater.quitAndInstall(false,true)
      // If macOS hasn't restarted the app by then, quit the ordinary way. The
      // downloaded update installs on quit.
      timers.setTimeout(() => app.quit(),20_000)?.unref?.()
      return true
    } catch (err) {
      installing = false
      d.log('update install failed: '+errorMessage(err))
      if (closed) d.afterInstallFailed()
      if (quiet) return false
      await dialog.showMessageBox({type:'warning', message:"Couldn't install the update",
        detail:'It will be tried again the next time you quit.\n\n'+errorMessage(err), buttons:['OK']})
      return false
    }
  }

  function startSchedule() {
    if (!status.ok || !automatic || everyTimer) return
    const tick = () => { if (automatic && d.hasOnlineWorkspace()) void check() }
    firstTimer = timers.setTimeout(tick,FIRST_CHECK_MS)
    everyTimer = timers.setInterval(tick,nightly ? NIGHTLY_EVERY_MS : EVERY_MS)
  }
  function stopSchedule() {
    if (firstTimer) timers.clearTimeout(firstTimer)
    if (everyTimer) timers.clearInterval(everyTimer)
    firstTimer = everyTimer = undefined
  }

  /** The owner came back to the app: catch up if the last check is old. */
  function checkIfStale() {
    if (automatic && everyTimer && lastCheck && d.now()-lastCheck >= (nightly ? NIGHTLY_STALE_MS : STALE_MS) && d.hasOnlineWorkspace()) void check()
  }

  function setAutomatic(on) {
    if (!status.ok) return
    automatic = on === true
    savePrefs()
    if (!automatic) stopSchedule()
    else if (d.hasOnlineWorkspace()) startSchedule()
    d.onChange(state)
  }

  function setNightly(on) {
    nightly = on
    savePrefs()
    pinFeed()
    if (everyTimer) { stopSchedule(); startSchedule() } // They check at different rates.
    d.onChange(state)
  }

  // A download of the other kind stops. One that is done can't be taken back:
  // macOS already has it, and installs it when the app quits.
  async function dropDownload() {
    const result = await Promise.resolve(looking).catch(() => null)
    if (state.kind !== 'downloading') return
    result?.cancellationToken?.cancel()
    // electron-updater hands out the old download until it has ended.
    await result?.downloadPromise?.catch(() => {})
    if (state.kind === 'downloading') set({kind:'idle'})
  }

  /** The menu item, and the switch in Settings. Turning it on asks first, and
   * looks for one right away. */
  async function chooseNightly(on) {
    if (!status.ok || on === nightly || choosing) return
    choosing = true
    try { await askNightly(on) } finally { choosing = false }
  }

  async function askNightly(on) {
    if (!on) {
      setNightly(false)
      await dropDownload()
      const waiting = state.kind === 'ready'
      if (!waiting && automatic) void check()
      await info('Nightly updates are off',waiting
        ? 'Azaris '+state.version+' is already downloaded and installs when you quit. After that you only get regular updates.'
        : 'You keep Azaris '+app.getVersion()+' until a regular update is newer.')
      return
    }
    const {response} = await dialog.showMessageBox({type:'question', message:'Get nightly updates?',
      detail:'You get each change soon after it is made, before it has been tried by many people. '+
        'Some may break things, and you can’t go back to an older version. You can turn this off at any time.',
      buttons:['Get Nightly Updates','Cancel'], defaultId:1, cancelId:1})
    if (response !== 0) { d.onChange(state); return } // Redraws the menu without the tick.
    setNightly(true)
    await dropDownload()
    if (state.kind === 'ready') {
      await info('Nightly updates are on','Azaris '+state.version+' is already downloaded and installs when you quit. Nightly updates follow after that.')
    } else void check({manual:true})
  }

  return {
    enabled:status.ok,
    reason:status.ok ? undefined : status.reason,
    state:() => state,
    automatic:() => automatic,
    nightly:() => nightly,
    chooseNightly,
    /** Which updates this copy gets, for its label and Settings. Null when it gets none. */
    channel:() => status.ok ? {version:app.getVersion(), nightly} : null,
    check,
    checkIfStale,
    install,
    setAutomatic,
    /** As the app opens: offers the move once per launch, unless the owner said not to ask again. */
    async offerMoveOnce() {
      if (!status.ok || updatable() || !declinedPath || readOptional(d.readText,declinedPath) !== undefined) return
      await offerMove({canStop:true})
    },
    /** When the waiting update finished downloading, or null. */
    readySince:() => state.kind === 'ready' ? readyAt : null,
    /** A window opened; Local, Live and Cloud start automatic checks. */
    workspaceOpened(mode) { if (ONLINE_MODES.includes(mode)) startSchedule() },
    /** Items for the app menu. Mac only; empty elsewhere. */
    menuItems() {
      if (d.platform !== 'darwin') return []
      const item = menuLabel(state)
      const items = [{label:item.label, enabled:item.enabled, click:() => void (item.action === 'install' ? promptRestart() : check({manual:true}))}]
      if (status.ok) items.push({label:'Check for Updates Automatically', type:'checkbox', checked:automatic, click:menu => setAutomatic(menu?.checked ?? !automatic)},
        {label:'Get Nightly Updates', type:'checkbox', checked:nightly, click:menu => void chooseNightly(menu?.checked ?? !nightly)})
      return items
    },
    stop:stopSchedule,
  }
}

module.exports = {createUpdater, eligibility, parseFeedConfig, menuLabel, updateView, FEED, NIGHTLY_FEED, FIRST_CHECK_MS, EVERY_MS, STALE_MS, NIGHTLY_EVERY_MS, NIGHTLY_STALE_MS}
