const {app, BaseWindow, dialog, ipcMain, Menu, net, Notification, protocol, screen, session, shell, systemPreferences, WebContentsView} = require('electron')
const {existsSync} = require('node:fs')
const {join} = require('node:path')
const {resolveIdentity, applyIdentity} = require(join(__dirname,'identity.cjs'))
const loadPackage = () => require(join(__dirname,'package.json'))
// First, before anything asks for a data folder. People see "Azaris" either way.
const identity = resolveIdentity({isPackaged:app.isPackaged, platform:process.platform, loadPackage})
applyIdentity(app,identity,process.platform)
if (identity.official) {
  const refused = require(join(__dirname,'launch-guard.cjs')).forbiddenSwitch()
  if (refused) {
    console.error('Azaris doesn’t start with '+refused+'.')
    app.exit(1)
    process.exit(1)
  }
}
const {modes, origin, ports, pickerTarget, navigation, locate, findRunning, versionOf, newer, entrance, signInCode, startReplay, useVM, dockerAction, computerMissing, sourceDiffers, startMemory} = require('./runtime.cjs')
const {bundledLima, createVM} = require(join(__dirname,'vm.cjs'))
const {createUpdater, updateView} = require(join(__dirname,'updater.cjs'))
const {cloudTarget} = require(join(__dirname,'cloud-target.cjs'))
const {createWindows} = require(join(__dirname,'app-window.cjs'))
const {registerScheme, servePages, pageURL} = require(join(__dirname,'app-protocol.cjs'))
const {cannotReach, offlinePage, workspace:workspaceWords} = require(join(__dirname,'offline-page.cjs'))
const {minimum, readState, rememberState, leftInCloud, leftElsewhere, rememberCloud} = require(join(__dirname,'window-state.cjs'))
const {createOneWindow} = require(join(__dirname,'one-window.cjs'))
const {closePage, hurryAll, askToDiscard} = require(join(__dirname,'page-closing.cjs'))
const {createBridge, permissionAllowed, macConnecting} = require(join(__dirname,'workspace-bridge.cjs'))
const {createMacAccess, createLocalAccess} = require(join(__dirname,'mac-access.cjs'))
const {createCloudBridge, channels} = require(join(__dirname,'cloud-bridge.cjs'))
const {readOffer, signedInWith} = require(join(__dirname,'cloud-offer.cjs'))
const {createNotifier} = require(join(__dirname,'cloud-notifications.cjs'))
const {microphoneAllowed} = require(join(__dirname,'cloud-policy.cjs'))

const mac = process.platform === 'darwin'
// Whether the system can hand this copy a link. From source, only the Mac app
// that `npm start` makes (checkout-app.cjs).
const getsLinks = app.isPackaged || mac && process.execPath.startsWith(join(__dirname,'dist/run/'))
const resources = app.isPackaged ? join(process.resourcesPath,'community') : join(__dirname,'dist/resources')
registerScheme(protocol)
// Fixed when the app is packaged (see cloud-target.cjs). Never accept a Cloud
// host, redirect or account identifier from the local renderer, process
// arguments, environment or an editable user file.
const target = cloudTarget({isPackaged:app.isPackaged, loadPackage})
const cloudName = 'Azaris Cloud'+(target.beta ? ' beta' : '')
// Docker for a Mac without it (vm.cjs). A workspace that ran here before keeps
// the Docker it is in.
const lima = bundledLima({packaged:app.isPackaged, resourcesPath:process.resourcesPath})
const vm = lima && createVM({limactl:lima, home:join(app.getPath('userData'),'vm')})
const usedBefore = existsSync(join(app.getPath('userData'),'Partitions/community-live'))
if (vm?.exists()) useVM(vm)
const bringsDocker = Boolean(vm && (vm.exists() || !usedBefore))
// Display only: the picker drops its Beta label, and the mention of Docker when
// the app brings its own. It never learns a Cloud host.
const pickerSays = {...(!target.beta && {cloud:target.name}), ...(bringsDocker && {docker:'included'})}
const pickerURL = pageURL('picker',Object.keys(pickerSays).length ? pickerSays : undefined)
const backLabel = 'Use Azaris on This Computer'
const cloudIntents = ['app','signin','signup','upgrade','import']
// The picker names an action, not an address.
const pickerCloudLinks = new Map(['signup','signin'].map(id => [pickerURL+'#cloud/'+id,id]))
const dockerDownload = 'https://www.docker.com/products/docker-desktop/'
const stateDir = join(app.getPath('userData'),'local')
const label = {local:'Local',live:'Live',replay:'Replay'}
const windows = createWindows({changed:windowsChanged})
// The app's window: the welcome screen, the local workspace and Cloud take turns
// in it. The offline demo has a window of its own.
const shown = createOneWindow({WebContentsView, changed:placeChanged, closed:placeClosed, named:title => isNightly() ? title+' (Nightly)' : title, create:() =>
  nativeWindow('Azaris',['window-state.json','workspace-live.json'],closeApp)})
const demo = createOneWindow({WebContentsView, closed:() => demo.destroy(), create:() =>
  nativeWindow('Azaris — Replay',['workspace-replay.json'],() => void closePage(demo.front()))})
// What lets Cloud agents use this Mac. Nothing of it loads until the owner has
// turned it on (mac-access.cjs). macAccess.running is null until then.
const macAccess = createMacAccess({app,dialog,identity,target,platform:process.platform,arch:process.arch,resourcesPath:process.resourcesPath})
// The same for the agents in the workspace on this computer, with switches of
// their own.
const localAccess = createLocalAccess({app,dialog,identity,platform:process.platform,resourcesPath:process.resourcesPath})
// Two bridges that never meet. cloudBridge answers only Cloud's page and
// localBridge only local workspace pages, each about its own agents.
let picker, replay, pending, updater, cloud, cloudBridge, localBridge
let quitting = false, closedAll = false // every page agreed to close
// An app connected in the browser while Azaris was closed: the page to open first.
let launched = false, returnPage = null

// Only instantiated after a deliberate Cloud action, or at launch for someone
// who works in Cloud (startsInCloud). Neither a cold URL launch nor opening
// Replay can start a sign-in or initialize a web session.
function cloudClient() {
  if (!cloud) {
    const {createCloud} = require(join(__dirname,'cloud.cjs'))
    cloud = createCloud({app,session,shell,dialog,systemPreferences,identity,origin:target.origin,getsLinks,
      createPage:options => shown.page('cloud',options), present:shown.show,
      bridge:{preload:macAccess.preload ?? join(__dirname,'cloud-preload.cjs'), settings:macAccess.included}, leave:openWorkspace,
      request:(url,options) => net.fetch(url,options),
      browse, opened:win => windows.add(win,'cloud'), kept:quitCancelled,
      navigated:url => {
        macAccess.running?.arrived(url)
        rememberPlace()
      }})
    // From now on there is a Cloud session, which alone says nothing (startsInCloud).
    if (!usesCloud()) notInCloud()
  }
  return cloud
}

// Agents have a Chrome of their own, and links must never open in that one.
const browse = url => {
  const access = macAccess.running ?? localAccess.running
  return access ? access.openLink(url) : shell.openExternal(url)
}

// An empty window where it was last left. names are the files that may say where.
function nativeWindow(title, names, closing) {
  const folder = app.getPath('userData')
  const screens = screen.getAllDisplays().map(display => display.workArea)
  const saved = names.map(name => readState(folder,screens,name)).find(Boolean)
  const win = new BaseWindow({
    title, width:1280, height:860, ...(saved && {x:saved.x, y:saved.y, width:saved.width, height:saved.height}),
    minWidth:minimum.width, minHeight:minimum.height, show:false,
    backgroundColor:'#141517', icon:join(resources,'icon.png'),
  })
  // Maximizing also shows the window, so not before it has something to show.
  if (saved?.maximized) win.once('show',() => win.maximize())
  rememberState(win,folder,names[0])
  win.on('close',event => {
    if (closedAll) return
    event.preventDefault() // Its pages are asked first.
    closing()
  })
  // Electron only says this about a BrowserWindow.
  win.on('focus',() => app.emit('browser-window-focus',{},win))
  return win
}

// As in every Mac app that keeps working, closing the window only puts it away.
// Someone who gives up signing in to Cloud finds what they came from next time.
function closeApp() {
  if (!mac) return app.quit()
  if (shown.role() === 'cloud' && !usesCloud() && !cloud.inApp() && !cloud.busy()) shown.select(localWorkspace() ?? pickerPage())
  shown.hide()
}

// The Dock icon shows one number: what waits in Cloud and in the local workspaces.
const waiting = {cloud:0, local:0}
const dock = place => ({setBadgeCount(count) {
  waiting[place] = count
  app.setBadgeCount?.(waiting.cloud+waiting.local)
}})

// The owner kept a page with unsaved changes, so the app is not quitting after
// all. Otherwise Cloud and the welcome screen would stay shut until a restart.
function quitCancelled() { quitting = false }

// The next launch opens where the app was left. Neither the sign-in page nor
// the "can't reach" page says the owner works in Cloud, but signing out ends it.
// Without a choice, such as a session that ended, an owner who only uses Cloud still starts there.
const notInCloud = (chosen = true) => rememberCloud(app.getPath('userData'),false,identity.official && Boolean(cloud) && (chosen || !cloudFirst))
function rememberPlace() {
  if (quitting) return // A page brought forward to ask about its work isn't where they were.
  const role = shown.role()
  if (role === 'cloud' && cloud.inApp()) rememberCloud(app.getPath('userData'),true)
  else if (role && role !== 'cloud') notInCloud()
  else if (role && ['/login','/signup'].includes(cloud.path())) notInCloud(false)
}

function placeChanged() {
  rememberPlace()
  buildMenu()
}

// The page in front is gone: a workspace that was stopped, or Cloud after its
// sign-in was cleared, which gives way to what it had replaced.
function placeClosed(page, behind) {
  if (quitting) return
  if (page.role === 'cloud') notInCloud()
  buildMenu()
  if (page.role === 'cloud' && behind && behind !== picker) void bringBack(behind)
  else showPicker()
}

function windowsChanged(role, event) {
  if (role !== 'cloud') return
  buildMenu()
  if (event === 'closed' && !windows.list('cloud').length) dock('cloud').setBadgeCount(0)
  if (event === 'opened') updater?.workspaceOpened('cloud')
}

const cloudPartition = target.beta ? identity.partitions.beta : identity.partitions.production
let askingAboutCloud = false
let updateNote // held, or its click stops working
async function openCloud(intent, source, agreed = false) {
  if (![...cloudIntents,'settings'].includes(intent) || quitting || askingAboutCloud) return
  try {
    if (intent === 'import' && !target.importProfiles) {
      askingAboutCloud = true
      await dialog.showMessageBox(source.window,{
        type:'info', message:'Profile import isn’t available yet',
        detail:'Azaris Cloud can’t import Community profiles in this version. Nothing was sent. Your local agent and any file you exported stay on this computer.',
        buttons:['OK'],
      })
      return
    }
    // A local workspace runs a separate server, so its request starts a Cloud
    // session only after the owner agreed, once. After that they are just
    // switching: the request names a page of Cloud and carries nothing.
    if (source && !agreed && (intent === 'import' || !cloud?.inApp() && !openedCloudBefore)) {
      askingAboutCloud = true
      const {response} = await dialog.showMessageBox(source.window,{
        type:'question', message:'Open '+cloudName+'?',
        detail:intent === 'import' ? 'You’ll choose the profile file in Cloud and review it before creating a new agent. Nothing is sent by opening Cloud.'
          : 'Cloud is a separate online workspace, and it opens in this window. Your local chats, memory, files and keys stay on this computer. To come back, choose Local at the bottom of the sidebar, or Cloud → '+backLabel+' in the menu bar. You can review paid plans before checking out.',
        buttons:[intent === 'upgrade' ? 'View plans' : intent === 'signup' ? 'Create account' : 'Open Cloud','Cancel'],
        defaultId:0,cancelId:1,
      })
      if (response !== 0 || source.isDestroyed() || quitting) return
    }
    if (getsLinks && !app.isDefaultProtocolClient(identity.scheme)) {
      app.setAsDefaultProtocolClient(identity.scheme)
    }
    openedCloudBefore = true
    await cloudClient().open(intent)
  } catch {
    dialog.showErrorBox('Could not open Cloud','Check your connection and try opening Cloud again.')
  } finally { askingAboutCloud = false }
}

// Whether the owner already works in Cloud, or is in the middle of signing in or
// paying. Then the menu of servers goes straight there. Anyone else sees what
// Cloud is first. Without a Cloud session on this computer, none is made to look.
async function knowsCloud() {
  if (usesCloud() || cloud?.inApp() || cloud?.busy()) return true
  if (!openedCloudBefore) return false
  try { return signedInWith(await session.fromPartition(cloudPartition).cookies.get({url:target.origin})) } catch { return true }
}

// Someone who already has a Cloud session, or is in the middle of signing in,
// goes on there instead of to an empty sign-up form.
async function cloudFromPicker(intent) {
  return openCloud(intent === 'signup' && await knowsCloud() ? 'signin' : intent)
}

// azarisDesktop.cloud on a workspace's page (workspace-bridge.cjs). Its upgrade
// screen says what Cloud is, so opening Cloud from there isn't asked about again.
function cloudForPage(win, name, intent) {
  if (win.role !== 'workspace') return null // The offline demo stays offline.
  if (name === 'known') return knowsCloud()
  if (name === 'offer') return readOffer((url,options) => net.fetch(url,options),target.origin)
  if (['signin','signup'].includes(intent)) return openCloud(intent,win,true)
}

async function clearCloud() {
  try {
    if (!await cloudClient().closeSession()) return
    // Also when no Cloud page was open. From here on it is as if Cloud was never used.
    openedCloudBefore = cloudFirst = false
    notInCloud()
  }
  catch { dialog.showErrorBox('Could not clear Cloud sign-in','Close Cloud and try again.') }
}

function acceptCloudLink(raw) {
  if (quitting || typeof raw !== 'string' || !raw.startsWith(identity.scheme+'://') || raw.length > 2048) return
  if (cloud) return void cloud.handleLink(raw)
  // Opened by the link that ends connecting an app. It only names a page, and
  // only someone who starts in Cloud gets it. A sign-in link is never kept.
  const page = require(join(__dirname,'cloud-policy.cjs')).connectReturn(raw,identity.scheme)
  if (!page) return
  if (!launched) returnPage = page
  else if (usesCloud()) cloudClient().show(target.origin+page)
}

// base is a workspace's own address. The welcome screen has none and gets no permissions.
function preferences(partition, base) {
  const isolated = session.fromPartition(partition)
  isolated.setPermissionRequestHandler((wc,permission,done,details) => {
    if (!base || !permissionAllowed(permission,details?.requestingUrl || wc.getURL(),base,details?.mediaTypes)) return done(false)
    if (permission !== 'media' || !mac) return done(true)
    // Someone chose to talk, so macOS may ask now, never earlier.
    void microphoneAllowed(systemPreferences).then(done,() => done(false))
  })
  isolated.setPermissionCheckHandler((_wc,permission,requester,details) => Boolean(base) &&
    permissionAllowed(permission,requester,base,[details?.mediaType === 'video' ? 'video' : 'audio']))
  return {session:isolated, contextIsolation:true, nodeIntegration:false, sandbox:true, webSecurity:true,
    webviewTag:false, devTools:!app.isPackaged,
    // macOS checks spelling itself. Elsewhere this would download a dictionary from Google.
    spellcheck:mac && Boolean(base)}
}

let requestedMode, pickerReady = false
function focusRequestedMode() {
  if (!requestedMode || !pickerReady) return
  picker.webContents.send('community:focus-mode', requestedMode)
  requestedMode = undefined
}

function pickerPage() {
  if (picker) return picker
  const prefs = {...preferences('picker'), preload:join(__dirname,'picker/preload.cjs')}
  servePages(prefs.session,'picker')
  picker = shown.page('picker',{title:'Azaris', webPreferences:prefs})
  picker.webContents.setWindowOpenHandler(({url}) => {
    const intent = pickerCloudLinks.get(url)
    if (intent) void cloudFromPicker(intent)
    else if (url === dockerDownload) void shell.openExternal(dockerDownload).catch(() =>
      dialog.showErrorBox('Could not open your browser', 'Go to '+dockerDownload))
    return {action:'deny'}
  })
  pickerReady = false
  picker.webContents.on('did-start-loading',() => { pickerReady = false })
  picker.webContents.on('did-finish-load',() => {
    pickerReady = true
    focusRequestedMode()
  })
  picker.webContents.on('will-navigate',event => event.preventDefault())
  picker.once('closed',() => { picker = null })
  void picker.loadURL(pickerURL).catch(() => {}) // Closed while loading.
  return picker
}

function showPicker(mode) {
  if (quitting) return
  requestedMode = mode
  shown.show(pickerPage())
  focusRequestedMode()
}

// Skip the welcome screen when the workspace is already running. This only ever
// reopens one. Starting Docker services always takes a click.
let launching = false
async function launch() {
  if (launching) return
  launching = true
  const before = shown.front()
  pickerPage()
  try {
    if (await findRunning('live') && !quitting && !localWorkspace()) await openMode('live')
  } finally {
    launching = false
    // Unless the owner opened Cloud meanwhile.
    if (!localWorkspace() && !quitting && shown.front() === before) showPicker()
  }
}

const used = partition => existsSync(join(app.getPath('userData'),'Partitions',partition.replace('persist:','')))
// As the app opened. Cloud's session starts only after the owner agreed.
let openedCloudBefore = leftInCloud(app.getPath('userData')) || used(cloudPartition)
// Whoever last left the app in Cloud, and whoever has only ever used Cloud: the
// hosted app this one replaced left its session here, or their agents use this Mac.
const startsInCloud = () => leftInCloud(app.getPath('userData')) ||
  !leftElsewhere(app.getPath('userData')) && !used('persist:community-live') && (Boolean(macAccess.running) || identity.official && used(identity.partitions.production))
let cloudFirst = startsInCloud() // As the app opened.
// A session alone doesn't say it here: opening the sign-in page makes one.
const usesCloud = () => cloudFirst || Boolean(macAccess.running) || leftInCloud(app.getPath('userData'))

function openFirst() {
  if (quitting) return
  const page = returnPage
  launched = true
  returnPage = null
  if (page && usesCloud()) cloudClient().show(target.origin+page)
  else if (startsInCloud()) void openCloud('app')
  else void launch()
}

async function startMacAccess(options) {
  await macAccess.start({
    cloud:{
      window:shown.window,
      show:url => { if (!quitting) cloudClient().show(url) },
      send:(channel,value) => cloud?.send(channel,value),
      handle:cloudBridge.handle,
    },
    windowOpened:(win,role) => windows.add(win,role),
    windowVisible:() => [shown,demo].some(one => one.onScreen()),
    changed:buildMenu,
    quitting:() => quitting,
    updates:{
      readySince:() => updater.readySince(), checkIfStale:() => updater.checkIfStale(),
      installQuietly:async () => !localAccess.running?.busy() && updater.install({quiet:true}),
    },
  },options)
  cloudBridge.withdraw('offer')
  updater.workspaceOpened('cloud')
  buildMenu()
}

// The agents on this computer use this Mac through the workspace's own server,
// in Live mode only. Local mode's small model has no tools.
async function startLocalAccess() {
  await localAccess.start({
    window:shown.window,
    async workspace() {
      const found = await locate('live').catch(() => null)
      const code = found && await signInCode('live',found.port,stateDir)
      return code ? {origin:origin(found.port),code} : null
    },
    windowOpened:(win,role) => windows.add(win,role),
    changed:view => {
      localBridge.macChanged(view,localAccess.running?.origin())
      buildMenu()
    },
  })
  buildMenu()
}

// azarisDesktop.mac on the workspace's page (workspace-bridge.cjs).
async function macForPage(win, name, args) {
  if (!localAccess.running) {
    if (name === 'turnOn') await localAccess.turnOn(shown.onScreen() ? win.window : null,startLocalAccess)
    if (!localAccess.running) return localAccess.offer()
  }
  // Another program could have taken the address, page and all.
  if (localAccess.running.origin() !== localBridge.base(win)) return macConnecting
  const kebab = {turnOn:'get'}[name] ?? name.replace(/[A-Z]/g,letter => '-'+letter.toLowerCase())
  return localAccess.running.handlers['web-mac:'+kebab](...args)
}

async function launchWithMacAccess() {
  try {
    if (macAccess.handOff()) return app.exit(0)
    const hidden = macAccess.quiet()
    await startMacAccess({hidden})
    if (hidden && !returnPage) launched = true
    else openFirst()
  } catch (error) {
    console.error('Mac access did not start:',error?.message)
    openFirst()
    dialog.showErrorBox('Your agents can’t use this Mac right now','Quit Azaris and open it again. Your settings are kept.')
  }
}

// window.azarisDesktop on Cloud's page. Outside a Mac build it only has place.
function openBridge() {
  cloudBridge = createCloudBridge({ipcMain,trusts:event => Boolean(cloud?.trusts(event))})
  // As the menu does: it only brings forward what the owner has here.
  cloudBridge.handle('place',{[channels.placeComputer]:() => { if (shown.role() === 'cloud') openWorkspace() }})
  if (!macAccess.included) return
  cloudBridge.handle('updates',{
    [channels.updateGet]:() => updateView(updater.state()),
    [channels.updateInstall]:() => updater.install(),
    [channels.updateChannel]:() => updater.channel(),
    [channels.updateNightly]:async on => { await updater.chooseNightly(on === true); return updater.channel() },
  })
  const notifier = createNotifier({app:dock('cloud'),Notification,opened:tag => {
    cloud?.show()
    cloud?.send(channels.notifyClick,tag)
  }})
  cloudBridge.handle('notifications',{[channels.notifyShow]:notifier.show, [channels.notifyBadge]:notifier.setBadge})
  if (macAccess.wanted) return
  const offer = macAccess.offer({
    signedIn:async () => Boolean(await cloud?.signedIn()), turnOn:startMacAccess,
    // On a hidden window nobody would see the question.
    parent:() => shown.role() === 'cloud' && shown.onScreen() ? shown.window() : null,
  })
  cloudBridge.handle('offer',{
    [channels.offerGet]:offer.get,
    [channels.offerAccept]:async () => {
      const result = await offer.accept()
      // After the answer has reached the page. The next load gets every key.
      if (result.ok) setTimeout(() => cloud?.reload(),250)
      return result
    },
  })
}

const bringUp = page => (page.role === 'replay' ? demo : shown).show(page)

// A page that was put away outlives its workspace, which may have been
// stopped in Docker since. Starting it takes a click on the welcome screen.
async function bringBack(win) {
  if (quitting) return
  bringUp(win)
  if (win !== windows.find('workspace','live') || await locate('live').catch(() => true)) return
  if (!quitting && !pending && !win.isDestroyed()) showPicker('live')
}

// The workspace the owner used last, which may only be hidden.
const localWorkspace = () => windows.find('workspace','live') ?? windows.find('workspace','local')

function openWorkspace() {
  const win = localWorkspace()
  if (win) void bringBack(win)
  else void launch()
}

// The app's window as it was left.
function openApp() {
  if (quitting) return
  const win = shown.front() ?? localWorkspace()
  if (win) void bringBack(win)
  else openFirst()
}

// The workspace in front, in the browser too. The browser signs in by itself,
// with a link of its own that works once. Both show the same chats.
let toBrowser = false
async function openInBrowser(win) {
  if (toBrowser) return
  toBrowser = true
  try {
    const mode = win ? modes.find(mode => windows.find('workspace',mode) === win) : 'live'
    const found = mode === 'replay' ? replay && {port:ports.replay} : await locate(mode).catch(() => null)
    if (!found) return win ? void bringBack(win) : showPicker(mode)
    const url = mode === 'replay' ? origin(found.port)+'/'
      : await entrance(mode,found.port,async () => ({version:await versionOf(found.port), signedIn:false}),stateDir)
    await browse(url)
  } catch {
    dialog.showErrorBox('Could not open your browser','Check that Azaris is running and that this computer has a default browser. Then try again.')
  } finally { toBrowser = false }
}

function browserFromMenu() {
  if (demo.isFocused()) return void openInBrowser(demo.front())
  const win = localWorkspace()
  if (shown.role() !== 'cloud' && (win || !startsInCloud())) return void openInBrowser(win)
  void browse(target.origin+(cloud?.inApp() ? cloud.path() : '/app')).catch(() =>
    dialog.showErrorBox('Could not open your browser','Go to '+target.origin))
}

// Settings of whatever is in front: Cloud's when that is the window in use.
function openSettings(page = '/app/settings', place) {
  if (quitting) return
  const win = localWorkspace()
  if (place !== 'local' && (shown.role() === 'cloud' || !win && startsInCloud())) return void openCloud('settings')
  if (!win) return void launch()
  bringUp(win)
  void win.loadURL(localBridge.base(win)+page).catch(() => {}) // Kept by an unsaved page, or offline.
}

async function openDemo() {
  const {error} = await openMode('replay')
  if (error) dialog.showErrorBox('Could not open the demo',error)
}

function closeReplay() {
  replay?.stop()
  replay = null
}

function showWorkspace(mode, port) {
  if (quitting) throw Object.assign(Error('Azaris is quitting'),{code:'CANCELED'})
  const base = origin(port), hasMac = mode === 'live' && localAccess.included
  const win = windows.add((mode === 'replay' ? demo : shown).page(mode === 'replay' ? 'replay' : 'workspace',{
    title:'Azaris'+(mode === 'live' ? '' : ' — '+label[mode]), loadsFirst:true,
    webPreferences:{...preferences('persist:community-'+mode,base), preload:join(__dirname,'workspace-preload.cjs'),
      additionalArguments:['--azaris-workspace='+base, ...(hasMac ? ['--azaris-mac'] : [])]},
  }),'workspace',mode)
  localBridge.add(win,base,{mac:hasMac})
  let opened = false
  const wc = win.webContents
  // Display only: the page drops its beta wording and import link.
  if (!target.beta) wc.setUserAgent(wc.getUserAgent()+' AzarisCloud/'+target.name)
  wc.setWindowOpenHandler(({url}) => {
    const mode = pickerTarget(url,base)
    if (mode) showPicker(mode)
    const intent = cloudIntents.find(id => url === base+'/__azaris/cloud/'+id)
    if (intent) void openCloud(intent,win)
    // The provider login form handles blocked popups via its browser link and return-address field.
    if (navigation(url,base) === 'external') void browse(url).catch(() => {})
    return {action:'deny'}
  })
  const guard = (event,url) => {
    if (navigation(url,base) !== 'workspace') event.preventDefault()
  }
  wc.on('will-navigate',guard)
  wc.on('will-redirect',guard)
  // Before it has opened once, a failure goes back to the welcome screen instead.
  wc.on('did-fail-load',(_event,code,_description,raw,isMainFrame) => {
    if (!isMainFrame || !opened || !cannotReach(code) || win.isDestroyed()) return
    const retry = navigation(raw,base) === 'workspace' && !new URL(raw).pathname.startsWith('/enter') ? raw : base+'/'
    void win.loadURL(offlinePage(retry,workspaceWords,mode === 'live' && {label:'Start Azaris',url:base+'/__azaris/workspaces/live',popup:true})).catch(() => {})
  })
  wc.on('will-prevent-unload',event => askToDiscard(event,win,{dialog, message:'Discard unsaved changes?', show:bringUp, kept:quitCancelled}))
  return enter(win,mode,port).then(() => {
    opened = true
    bringUp(win)
    updater?.workspaceOpened(mode)
    if (mode === 'live') localAccess.running?.nudge()
  }).catch(() => {
    win.destroy()
    throw Error('The workspace did not load. Check that it is running and try again.')
  })
}

// Opens a workspace's first page, signed in.
async function enter(win, mode, port) {
  const isolated = session.fromPartition('persist:community-'+mode)
  const hello = async url => {
    const res = await isolated.fetch(url,{credentials:'include'})
    return res.ok ? res.json() : {}
  }
  const url = mode === 'replay' ? origin(port)+'/' : await entrance(mode,port,hello,stateDir)
  // The sign-in page moves on by itself, maybe before it counts as loaded.
  await win.loadURL(url).catch(err => { if (err?.code !== 'ERR_ABORTED') throw err })
}

// Unlike Docker Desktop, the VM doesn't start with the Mac, so after a restart
// the welcome screen offers to start the workspace, not to set one up.
const setUpInVM = () => usedBefore && Boolean(vm?.exists())

// What Docker is busy with, for the welcome screen. It can take many minutes.
let work
async function docker(kind, mode, action) {
  const stop = new AbortController()
  const now = work = {kind, began:Date.now(), heard:Date.now(), steps:0, building:true, stop}
  try {
    return await dockerAction(resources,stateDir,mode,action,{signal:stop.signal, vm, usedBefore,
      report:({building,steps}) => Object.assign(now,{building,steps,heard:Date.now()})})
  } finally { work = undefined }
}

function progress() {
  const minutes = since => Math.floor((Date.now()-since)/60_000)
  return {working:work.kind, minutes:minutes(work.began), steps:work.steps, quiet:minutes(work.heard) > 0,
    canStop:work.building && !work.stop.signal.aborted}
}

const withoutComputer = {type:'warning', message:'Commands and files are off for now', buttons:['OK'],
  detail:'Azaris is ready, but the computer your agents run commands and keep files on couldn’t be set up. Check your internet connection and free disk space. Then quit Azaris and open it again to set it up.'}

// Asked on the welcome screen, which may not be showing yet.
async function ask(question) {
  showPicker()
  if (quitting) return {response:question.cancelId}
  return dialog.showMessageBox(shown.window(),question)
}

async function openMode(mode) {
  if (quitting) return {}
  if (pending) return {error:'A workspace is already starting.'}
  pending = mode
  try {
    const existing = windows.find('workspace',mode)
    // One that answers slowly is still the one in the window.
    const found = existing && mode !== 'replay' ? await locate(mode).catch(() => true) : true
    if (existing && (found === true || found && localBridge.base(existing) === origin(found.port))) {
      if (!localBridge.reached(existing)) void existing.loadURL(localBridge.base(existing)+'/').catch(() => {})
      bringUp(existing)
      return {}
    }
    let port, computer = true
    if (mode === 'replay') {
      replay ??= startReplay(resources,() => {
        replay = null
        if (demo.window() && !quitting) {
          demo.destroy()
          dialog.showErrorBox('Replay stopped','Open Replay again to start a fresh demo.')
        }
      })
      port = await replay.ready
    } else {
      let service = await locate(mode)
      if (!service) {
        // The welcome screen explains the Live setup before its button.
        const {response} = mode === 'live' ? {response:0} : await ask({
          type:'question', message:'Set up '+label[mode]+' with Docker?',
          detail:'This downloads Ollama, two models and local memory services. Allow several GB and several minutes.'+
            '\n\nDesktop creates its own data volume. Services keep running after you quit. Stop them from the Azaris menu.',
          buttons:['Set up '+label[mode],'Cancel'], defaultId:0, cancelId:1,
        })
        if (response !== 0) return {}
        const started = await docker(windows.find('workspace',mode) || setUpInVM() ? 'start' : 'setup',mode,'start')
        computer = started?.computer !== false
        service = await locate(mode)
        if (!service) throw Error('The workspace is still starting. Try again shortly.')
      }
      port = service.port
      if (mode === 'live' && computer) computer = await offerUpdate(port)
      if (mode === 'live') setUpMemory()
    }
    if (existing && !existing.isDestroyed() && localBridge.base(existing) === origin(port)) {
      // What was typed in a page that is still there stays.
      if (!localBridge.reached(existing)) await enter(existing,mode,port)
      bringUp(existing)
      return {}
    }
    // On another port it is another page. Work in this one is asked about first.
    if (existing && !await closePage(existing,{force:true})) return {}
    await showWorkspace(mode,port)
    if (!computer) void dialog.showMessageBox(windows.find('workspace',mode).window,withoutComputer)
    return {}
  } catch (error) {
    if (error.code === 'CANCELED') return {}
    return {error:error.message}
  } finally { pending = null }
}

// The app and the workspace it runs in Docker update separately. A workspace
// from a source checkout, on its own port, is not this app's to update.
// Resolves to false when the agents' computer could not be set up.
async function offerUpdate(port) {
  if (port !== ports.live) return true
  const mine = app.getVersion(), theirs = await versionOf(port).catch(() => mine)
  // Builds from a checkout keep their version while the code changes.
  const old = newer(mine,theirs) || !newer(theirs,mine) && await sourceDiffers(resources,stateDir)
  if (!old && !await computerMissing(stateDir)) return true
  const {response} = await ask(old ? {
    type:'question', message:'Update Azaris on this computer?',
    detail:'This version of the app comes with a newer workspace. Updating can take several minutes and interrupts running tasks for a moment. Your data stays.',
    buttons:['Update Azaris','Not now'], defaultId:0, cancelId:1,
  } : {
    type:'question', message:'Set up your agents’ computer?',
    detail:'Commands and files are off, because the computer your agents run them on isn’t running. Setting it up can take several minutes. Your data stays.',
    buttons:['Set Up','Not now'], defaultId:0, cancelId:1,
  })
  if (response !== 0) return true
  showPicker()
  try { return (await docker(old ? 'update' : 'computer','live','update'))?.computer !== false } catch (err) {
    if (err.code === 'CANCELED') return true
    if (!old) return false
    dialog.showErrorBox('Azaris was not updated',err.message+' Your workspace still runs the version from before.')
    return true
  }
}

// What learns from the chats comes while the workspace is already in use.
let memory = null
function setUpMemory() {
  if (memory || quitting) return
  const stop = new AbortController()
  const done = startMemory(resources,stateDir,{signal:stop.signal})
    .catch(error => { if (error.code !== 'CANCELED') console.error('Memory was not set up:',error.message) })
    .finally(() => { memory = null })
  memory = {stop, done}
}

let stopping = false
async function stopMode(mode) {
  if (pending || stopping) return
  stopping = true
  try { await stopServices(mode) } finally { stopping = false }
}

async function stopServices(mode) {
  const {response} = await dialog.showMessageBox({
    message:'Stop Azaris on this computer?',
    detail:'This interrupts running tasks, routines and messaging channels. Your saved data stays on disk. Workspaces started from a source checkout stay running.',
    buttons:['Cancel','Stop Azaris'],defaultId:0,cancelId:0,
  })
  if (response !== 1) return
  try {
    // Or it would start beside a workspace that has stopped.
    if (mode === 'live' && memory) { memory.stop.abort(); await memory.done }
    await dockerAction(resources,stateDir,mode,'stop')
    const win = windows.find('workspace',mode)
    // Closing the page in front already brings the welcome screen. One with work
    // the owner keeps, or that still runs from a checkout, stays, and so does Cloud.
    if (win && !await locate(mode)) await closePage(win)
    if (!windows.find('workspace',mode) && shown.role() !== 'cloud') showPicker()
  } catch (err) { dialog.showErrorBox('Could not stop services',err.message) }
}

// Before a quit or an update restart: every page is asked to close, the one in
// front first, and unsaved work in any of them calls it off. See page-closing.cjs.
let restarting = null // what a restart to update asks, which a quit may change
async function closePages(options) {
  const front = demo.isFocused() ? demo.front() : shown.front()
  const steps = [
    ...windows.list('workspace').map(page => ({first:page === front, close:() => closePage(page,options)})),
    ...(cloud ? [{first:front?.role === 'cloud', close:() => cloud.closeWindows(options)}] : []),
  ]
  quitting = true
  for (const {close} of steps.sort((a,b) => b.first-a.first)) {
    if (await close()) continue
    // What was in front may have closed before another page kept its work. The
    // owner didn't go there, so the next launch still opens where they were.
    quitting = true // rememberPlace waits for the next choice.
    if (!shown.front() && shown.window()) shown.select(localWorkspace() ?? windows.list('cloud').find(page => page.role === 'cloud') ?? pickerPage())
    quitting = false
    return false
  }
  closedAll = true
  shown.destroy()
  demo.destroy()
  return true
}

async function closePagesForUpdate({quiet = false} = {}) {
  // Don't interrupt a hosted checkout or a sign-in to confirm.
  if (cloud?.busy()) {
    if (!quiet) await dialog.showMessageBox({type:'info',message:'Finish in Cloud before updating',
      detail:'Complete or close the checkout or sign-in, then choose Restart to Update from the app menu.'})
    return false
  }
  if (quitting) return false
  restarting = {quiet}
  try { return await closePages(restarting) } finally { restarting = null }
}

function buildMenu() {
  const updates = updater?.menuItems() ?? []
  const access = macAccess.running, local = localAccess.running
  const here = access?.menu()
  const settings = {label:'Settings…',accelerator:'CmdOrCtrl+,',click:() => openSettings()}
  const stop = {label:'Stop Azaris on This Computer…',click:()=>stopMode('live')}
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(mac ? [{label:'Azaris',submenu:[
      {role:'about',label:isNightly() ? 'About Azaris Nightly' : 'About Azaris'}, ...updates,
      {type:'separator'},settings,{type:'separator'},stop,{type:'separator'},
      {role:'hide',label:'Hide Azaris'},{role:'hideOthers'},{role:'unhide'},{type:'separator'},{role:'quit',label:'Quit Azaris'},
    ]}] : [{label:'Azaris',submenu:[settings,{type:'separator'},stop,{type:'separator'},{role:'quit',label:'Quit Azaris'}]}]),
    {role:'editMenu'},
    {label:'View',submenu:[
      // ⌘0 belongs to the window on a Mac.
      {role:'reload'},{role:'resetZoom',...(mac && {accelerator:'Cmd+Alt+0'})},{role:'zoomIn'},{role:'zoomOut'},
      {type:'separator'},{role:'togglefullscreen'}, ...(app.isPackaged ? [] : [{role:'toggleDevTools'}]),
    ]},
    {label:'Cloud',submenu:[
      {label:'Open Azaris Cloud'+(target.beta ? ' (beta)' : ''),click:()=>void openCloud('app')},
      ...(shown.role() === 'cloud' ? [{label:backLabel,click:openWorkspace}] : []),
      {label:'Create a Cloud account…',click:()=>void openCloud('signup')},
      {label:'Plans and billing…',click:()=>void openCloud('upgrade')},
      // Also with Mac access on, when no Cloud window may be open.
      ...(access || windows.list('cloud').length ? [{label:'Cloud settings…',click:()=>void openCloud('settings')}] : []),
      {type:'separator'},
      {label:'Clear Cloud sign-in on this computer…',click:()=>void clearCloud()},
    ]},
    ...(access || local ? [{label:'This Mac',submenu:[
      ...(access ? [
        {label:'Cloud agents: '+here.status,enabled:false},
        {type:'separator'},
        {label:here.paused ? 'Resume Agents on This Mac' : 'Pause Agents on This Mac',enabled:here.connected || here.paused,
          click:() => access.setPaused(!here.paused)},
        {label:'Recent Activity…',click:() => access.openActivity()},
        {label:'Settings for This Mac…',click:() => access.openSettings()},
      ] : []),
      ...(access && local ? [{type:'separator'}] : []),
      ...(local ? [
        {label:'Agents on this computer: '+local.menu().status,enabled:false},
        {label:local.menu().paused ? 'Resume Agents on This Computer' : 'Pause Agents on This Computer',
          click:() => local.setPaused(!local.menu().paused)},
        {label:'What They Can Use…',click:() => openSettings('/app/settings#computer','local')},
      ] : []),
    ]}] : []),
    {role:'window',label:'Window',submenu:[
      {label:'Azaris',accelerator:mac ? 'Cmd+0' : 'Ctrl+Shift+O',click:openApp},
      {label:'Open in Browser',click:browserFromMenu},
      {type:'separator'},{role:'minimize'}, ...(mac ? [{role:'zoom'}] : []),{role:'close'},
    ]},
    {role:'help',submenu:[
      {label:'Open Offline Demo',click:()=>void openDemo()},
      {label:'Show Third-Party Notices',click:()=>shell.showItemInFolder(join(resources,'notices','THIRD_PARTY_NOTICES.md'))},
    ]},
  ]))
}

// With nightly updates on, the app says so wherever it shows its name, and its
// Dock icon is dark. Both kinds of update are the same app, so its icon in
// Finder, and in the Dock while it is closed, stays the regular one.
const isNightly = () => updater?.channel?.()?.nightly === true
let labeled = false
function labelApp() {
  const nightly = isNightly()
  app.setAboutPanelOptions?.({applicationName:nightly ? 'Azaris Nightly' : 'Azaris', applicationVersion:app.getVersion(),
    copyright:'© 2026 Azaris LLC', website:'https://azaris.ai'})
  if (nightly === labeled) return
  labeled = nightly
  shown.retitle()
  // It is only a label: never stop the app for it.
  try { app.dock?.setIcon(join(resources,nightly ? 'dock-nightly.png' : 'dock.png')) } catch (err) { console.error('Dock icon:',err) }
  localBridge.channelChanged(updater.channel())
  cloud?.send(channels.updateChannelChanged,updater.channel())
}

function setup() {
  localBridge = createBridge({app:dock('local'), ipcMain, Notification, show:bringUp, update:() => updater?.state(), install:() => updater?.install(),
    channel:() => updater?.channel() ?? null, chooseNightly:on => updater?.chooseNightly(on), browser:openInBrowser, mac:macForPage, cloud:cloudForPage})
  for (const [channel,handler] of Object.entries({
    check:async mode => {
      if (work) return progress()
      // Only an instance we started can be reused as the bundled demo.
      if (mode === 'replay') return replay && await replay.ready ? 'running' : 'included'
      try { return await locate(mode) ? 'running' : windows.find('workspace',mode) || mode === 'live' && setUpInVM() ? 'stopped' : 'setup' } catch (err) {
        if (err.code === 'SILENT') return 'waiting'
        throw err
      }
    },
    open:openMode,
    // Only while it builds: nothing that runs has changed yet.
    cancel:() => { if (work?.building) work.stop.abort() },
  })) {
    ipcMain.handle('community:'+channel,(event,mode) => {
      if (event.sender !== picker?.webContents || event.senderFrame !== picker.webContents.mainFrame ||
          event.senderFrame.url !== pickerURL || !modes.includes(mode)) throw Error('Invalid workspace request')
      return handler(mode)
    })
  }
  // A page can ask how far a download is and restart into one that is ready,
  // nothing else. Off unless this is an official packaged Mac release (see
  // updater.cjs).
  updater = createUpdater({
    app, dialog, platform:process.platform, arch:process.arch,
    resourcesPath:process.resourcesPath, userDataDir:app.getPath('userData'),
    hasOnlineWorkspace:() => Boolean(macAccess.running || windows.list('cloud').length ||
      windows.find('workspace','local') || windows.find('workspace','live')),
    closeWorkspaces:closePagesForUpdate,
    confirmRestart:async () => !macAccess.running || await macAccess.running.confirmRestart(),
    afterInstallFailed:() => { quitting = closedAll = false; openFirst() },
    onChange:state => {
      labelApp()
      buildMenu()
      localBridge.updateChanged(state)
      cloud?.send(channels.updateChanged,updateView(state))
    },
    onReady:version => {
      if (!Notification?.isSupported()) return // The menu and the sidebar still say it.
      const note = new Notification({title:'Azaris '+version+' is ready',
        body:'It installs when you quit Azaris. Click to restart and update now.'})
      note.on('click',() => void updater.install())
      note.show()
      updateNote = note
    },
  })
  openBridge()
  labelApp()
  buildMenu()
  app.on('activate',() => {
    macAccess.running?.activated()
    localAccess.running?.activated()
    // Leave the windows alone when the owner can already see one.
    if (!quitting && !shown.onScreen() && !demo.onScreen()) openApp()
  })
  app.on('browser-window-focus',() => updater?.checkIfStale())
  if (localAccess.wanted) void startLocalAccess().catch(error => {
    console.error('Mac access for local agents did not start:',error?.message)
  })
  if (macAccess.wanted) void launchWithMacAccess().then(offerMove)
  else {
    openFirst()
    offerMove()
  }
}

// From Downloads or a disk image the app can't update itself. Someone who only
// works locally isn't asked until they check for updates.
function offerMove() {
  if (usesCloud() && !quitting) void updater.offerMoveOnce()
}

if (!app.requestSingleInstanceLock()) {
  if (!app.isPackaged) console.log('Azaris is already open. Quit it first to run this checkout.')
  app.quit()
} else {
  // macOS emits open-url. Windows/Linux deliver the URL on a second
  // invocation. Never log either, nor keep a sign-in link for later.
  app.on('open-url',(event,url) => { event.preventDefault(); acceptCloudLink(url) })
  app.on('second-instance',(_event,argv) => {
    const links = (argv ?? []).filter(arg => typeof arg === 'string' && arg.startsWith(identity.scheme+':'))
    if (links.length === 1) acceptCloudLink(links[0])
    else if (!links.length && app.isReady() && !quitting) openApp()
  })
  // The pages are asked before the app quits, which then starts over.
  app.on('before-quit',event => {
    if (closedAll || !shown.window() && !demo.window()) {
      quitting = true
      return
    }
    event.preventDefault()
    if (restarting) {
      Object.assign(restarting,{quiet:false, force:true})
      return hurryAll()
    }
    if (quitting) return
    rememberPlace()
    void closePages({force:true}).then(closed => { if (closed) app.quit() })
  })
  app.on('will-quit',() => { cloud?.dispose(); updater?.stop(); macAccess.running?.stop(); localAccess.running?.stop(); closeReplay() })
  app.on('window-all-closed',() => { if (!mac) app.quit() })
  if (macAccess.wanted) {
    try { macAccess.watch() } catch (error) { console.error('Crash reports did not start:',error?.message) }
  }
  app.whenReady().then(setup)
}
