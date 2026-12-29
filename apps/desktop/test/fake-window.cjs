// The app's native window and the pages in it, without Electron. Test files
// extend View with what their pages need.
'use strict'
const {EventEmitter} = require('node:events')

function fakeWindows() {
  const natives = [], views = []
  class BaseWindow extends EventEmitter {
    visible = false
    minimized = false
    maximized = false
    full = false
    bounds = {x:0,y:0,width:1280,height:860}
    constructor(options) {
      super()
      this.options = options
      this.title = options.title
      const children = this.children = []
      this.contentView = Object.assign(new EventEmitter(),{
        addChildView(view, at) {
          if (children.includes(view)) children.splice(children.indexOf(view),1)
          children.splice(at ?? children.length,0,view)
        },
        removeChildView:view => { children.splice(children.indexOf(view),1) },
        getBounds:() => ({x:0,y:0,width:this.bounds.width,height:this.bounds.height}),
      })
      natives.push(this)
    }
    setTitle(title) { this.title = title }
    isDestroyed() { return !!this.gone }
    isVisible() { return this.visible }
    show() { this.visible = true; this.emit('show') }
    hide() { this.visible = false }
    focus() { this.focused = true; this.emit('focus') }
    isFocused() { return !!this.focused }
    isMinimized() { return this.minimized }
    restore() { this.minimized = false }
    isMaximized() { return this.maximized }
    maximize() { this.maximized = true; this.visible = true }
    getNormalBounds() { return this.bounds }
    isFullScreen() { return this.full }
    // As on a Mac, where leaving takes a moment.
    setFullScreen(on) { if (on) this.full = true; else setImmediate(() => { this.full = false; this.emit('leave-full-screen') }) }
    close() {
      let kept = false
      this.emit('close',{preventDefault:() => { kept = true }})
      if (!kept) this.destroy()
    }
    destroy() {
      if (this.gone) return
      this.gone = true
      this.visible = false
      this.emit('closed')
    }
  }
  class View extends EventEmitter {
    shown = true
    constructor(options) {
      super()
      this.options = options
      this.webContents = Object.assign(new EventEmitter(),{
        focus() {},
        close:({waitForBeforeUnload} = {}) => {
          if (this.gone || waitForBeforeUnload && !this.agrees()) return
          this.gone = true
          this.webContents.emit('destroyed')
        },
      })
      views.push(this)
    }
    // What a page with unsaved work does.
    agrees() {
      let discard = !this.dirty
      if (this.dirty) this.webContents.emit('will-prevent-unload',{preventDefault:() => { discard = true }})
      return discard
    }
    /** 'picker', 'workspace' or 'cloud', by the preload main gave it. */
    get place() {
      const preload = this.options.webPreferences.preload ?? ''
      return preload.endsWith('picker/preload.cjs') ? 'picker' : preload.endsWith('workspace-preload.cjs') ? 'workspace' : 'cloud'
    }
    get native() { return natives.find(win => !win.gone && win.children.includes(this)) }
    get front() { return this.shown && this.native?.children.at(-1) === this }
    get visible() { return Boolean(this.front && this.native.visible) }
    isDestroyed() { return !!this.gone }
    setVisible(on) { this.shown = on }
    setBounds(bounds) { this.bounds = bounds }
    setBackgroundColor() {}
    /** The page goes away without asking. */
    end() { this.webContents.close() }
  }
  return {natives, views, BaseWindow, View}
}

module.exports = {fakeWindows}
