// What a local workspace page may use, and the app's side of workspace-preload.cjs.
// The page decides what deserves a notification. This side only shows it, brings
// the window back on a click and keeps the count on the Dock icon. Agents write
// some of what the page shows, so everything it sends is checked and shortened.
'use strict'

const allowed = ['notifications','clipboard-sanitized-write','fullscreen']

/** Notifications, copying, full screen and the microphone, for the workspace's own pages only.
 * Never the camera, screen, location or reading the clipboard. */
function permissionAllowed(permission, requester, base, media = []) {
  try { if (new URL(requester).origin !== base) return false } catch { return false }
  if (permission === 'media') return media.length > 0 && media.every(type => type === 'audio')
  return allowed.includes(permission)
}

const clip = (text, max) => {
  const line = text.replace(/\s+/g,' ').trim()
  return line.length > max ? line.slice(0,max-1)+'…' : line
}

/** The notification as it may be shown, or undefined for anything else. */
function cleanNotification(raw) {
  const {title,body,tag} = Object(raw)
  if (![title,body,tag].every(value => typeof value === 'string') || !tag || tag.length > 200) return
  const shown = clip(title,120)
  if (shown) return {title:shown, body:clip(body,300), tag}
}

const cleanCount = raw => Number.isFinite(raw) && raw > 0 ? Math.min(Math.floor(raw),9999) : 0

/** What the update button in the sidebar shows. */
const updateView = state => state?.kind === 'downloading' ? {kind:'downloading', version:state.version, percent:state.percent}
  : state?.kind === 'ready' ? {kind:'ready', version:state.version} : {kind:'none'}

/** What a page may ask about this Mac: the keys of azarisDesktop.mac. */
const macCalls = Object.freeze(['get','turnOn','update','addFolder','removeFolder','revokeRule','setAutoSend','activity','openPermission','reimportChrome','addChromeExtension'])

/** What a page may ask about Azaris Cloud: the keys of azarisDesktop.cloud. */
const cloudCalls = Object.freeze(['known','offer','open'])

/** What any other page on the workspace's address gets. */
const macConnecting = Object.freeze({off:true, reason:'connecting'})

function createBridge({app, ipcMain, Notification, show, update = () => {}, install = () => {}, channel = () => null, chooseNightly = () => {}, browser = () => {}, mac = () => null, cloud = () => null}) {
  const windows = new Map() // window -> its address
  const given = new Set() // windows with this Mac's controls
  const counts = new Map()
  const shown = new Map() // held so a click still works and a tag can replace its last one
  const count = (win, n) => {
    if (n) counts.set(win,n)
    else counts.delete(win)
    app.setBadgeCount?.([...counts.values()].reduce((sum,each) => sum+each,0))
  }
  const own = (win, base) => {
    try { return new URL(win.webContents.mainFrame.url).origin === base } catch { return false }
  }

  function notify(win, raw) {
    const note = cleanNotification(raw)
    if (!note || !Notification?.isSupported()) return false
    const key = windows.get(win)+'\n'+note.tag
    shown.get(key)?.close()
    const native = new Notification({title:note.title, body:note.body})
    const forget = () => { if (shown.get(key) === native) shown.delete(key) }
    shown.set(key,native)
    native.on('click',() => {
      forget()
      if (win.isDestroyed()) return
      show(win)
      win.webContents.send('workspace:notification-clicked',note.tag)
    })
    native.on('close',forget)
    native.show()
    return true
  }

  const calls = {
    update:() => updateView(update()),
    install:() => install(),
    channel:() => channel(),
    // The app asks before it turns them on. Answers with what is so afterwards.
    nightly:async (_win,on) => { await chooseNightly(on === true); return channel() },
    browser:win => browser(win), // never an address from the page
    notify,
    badge:(win,n) => count(win,cleanCount(n)),
    cloud:(win,name,arg) => cloudCalls.includes(name) ? cloud(win,name,arg) : null,
    // Only the workspace the agents that use this Mac live in.
    mac:(win,name,...args) => given.has(win) && macCalls.includes(name) ? mac(win,name,args.slice(0,3)) : null,
  }
  for (const [name,call] of Object.entries(calls)) {
    ipcMain.handle('workspace:'+name,(event,...args) => {
      const win = [...windows.keys()].find(win => !win.isDestroyed() && win.webContents === event.sender)
      if (!win || event.senderFrame !== win.webContents.mainFrame || !own(win,windows.get(win))) throw Error('Invalid workspace request')
      return call(win,...args)
    })
  }

  const tell = (name, value) => {
    for (const [win,base] of windows) {
      if (!win.isDestroyed() && own(win,base)) win.webContents.send('workspace:'+name,value)
    }
  }

  return {
    add(win, base, {mac = false} = {}) {
      windows.set(win,base)
      if (mac) given.add(win)
      // A new page counts for itself. The "can't reach" page has no count.
      win.webContents.on('did-start-navigation',details => {
        if (details?.isMainFrame && !details.isSameDocument) count(win,0)
      })
      win.once('closed',() => {
        windows.delete(win)
        given.delete(win)
        count(win,0)
      })
    },
    base:win => windows.get(win),
    /** Whether the window shows the workspace, not the "can't reach" page. */
    reached:win => own(win,windows.get(win)),
    /** at: the address of the workspace that uses this Mac, once it has proved what it is. */
    macChanged(view, at) {
      for (const win of given) {
        const base = windows.get(win)
        if (!win.isDestroyed() && own(win,base)) win.webContents.send('workspace:mac-changed',base === at ? view : macConnecting)
      }
    },
    updateChanged:state => tell('update-changed',updateView(state)),
    channelChanged:view => tell('channel-changed',view),
  }
}

module.exports = {createBridge, permissionAllowed, cleanNotification, cleanCount, updateView, macCalls, cloudCalls, macConnecting}
