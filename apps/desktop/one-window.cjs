// The app's window. It shows one page at a time: the welcome screen, a local
// workspace or Azaris Cloud. Each page is a view of its own, made with its own
// session and preload, so sharing a window gives Cloud and a local workspace
// nothing of each other. A page that isn't in front keeps running as it was left.
'use strict'
const {EventEmitter} = require('node:events')

function raise(win) {
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
}

/**
 * create() makes the empty native window, the first time there is a page for
 * it. changed() runs when another page comes to the front. closed(page, behind)
 * runs when the front page is really gone, with the one that was there before.
 * named(title) is a page's title as the window shows it.
 */
function createOneWindow({WebContentsView, create, changed = () => {}, closed = () => {}, named = title => title}) {
  const views = new Map() // page -> its view, the one shown last at the end
  let win, front, area, hiding = false

  function layout() {
    const {width,height} = area.getBounds()
    for (const view of views.values()) view.setBounds({x:0, y:0, width, height})
  }

  function open() {
    if (win) return
    win = create()
    area = win.contentView
    area.on('bounds-changed',layout)
    // A native window without a page of its own doesn't pass the keyboard on.
    win.on('focus',() => front?.webContents.focus())
    win.once('closed',() => {
      win = area = undefined
      for (const page of [...views.keys()]) page.destroy()
    })
  }

  /**
   * A new page, not shown yet. One that loads before it is shown is laid out
   * behind the front page, so it doesn't start at no size at all.
   */
  function page(role, {title, webPreferences, loadsFirst = false}) {
    open()
    const view = new WebContentsView({webPreferences})
    const {webContents} = view // The view forgets it when it closes.
    let gone = false
    const made = Object.assign(new EventEmitter(),{
      role, title, webContents,
      isDestroyed:() => gone,
      isVisible:() => made === front && onScreen(),
      loadURL:url => webContents.loadURL(url),
      /** Asks the page first, which may want to keep unsaved work. */
      close:() => webContents.close({waitForBeforeUnload:true}),
      destroy:() => { if (!gone) webContents.close() },
    })
    // The native window, for a question that belongs to this page.
    Object.defineProperty(made,'window',{get:() => win})
    webContents.once('destroyed',() => {
      const wasFront = made === front
      gone = true
      views.delete(made)
      if (wasFront) front = undefined
      area?.removeChildView(view)
      made.emit('closed')
      if (wasFront && win) closed(made,[...views.keys()].at(-1))
    })
    view.setBackgroundColor('#141517')
    view.setVisible(loadsFirst)
    views.set(made,view)
    area.addChildView(view,0)
    layout()
    return made
  }

  const retitle = () => { if (front) win.setTitle(named(front.title)) }

  /** Puts a page in front, also in a window that is hidden and stays so. */
  function select(page) {
    if (page === front || page.isDestroyed()) return
    const view = views.get(page), before = views.get(front)
    views.delete(page)
    views.set(page,view)
    front = page
    retitle()
    view.setVisible(true)
    area.addChildView(view) // On top. The old one goes once it is covered.
    before?.setVisible(false)
    changed()
  }

  function show(page) {
    select(page)
    if (page !== front) return
    hiding = false // Asked for again on its way out of full screen.
    raise(win)
    page.webContents.focus()
  }

  const onScreen = () => Boolean(win?.isVisible() && !win.isMinimized())

  function hide() {
    if (!win) return
    // Hiding a full-screen window leaves an empty black space behind.
    if (!win.isFullScreen()) return win.hide()
    if (hiding) return
    const leaving = win
    hiding = true
    leaving.once('leave-full-screen',() => {
      if (hiding && !leaving.isDestroyed()) leaving.hide()
      hiding = false
    })
    leaving.setFullScreen(false)
  }

  return {
    page, select, show, hide, onScreen, retitle,
    front:() => front,
    role:() => front?.role,
    window:() => win ?? null,
    isFocused:() => Boolean(win?.isFocused()),
    /** Ends the window and every page in it, asking nothing. */
    destroy:() => win?.destroy(),
  }
}

module.exports = {createOneWindow, raise}
