// The app's window and the pages that take turns in it, with fake Electron.
'use strict'
const {test} = require('node:test')
const assert = require('node:assert/strict')
const {createOneWindow} = require('../one-window.cjs')
const {fakeWindows} = require('./fake-window.cjs')

function setup() {
  const {natives,views,BaseWindow,View} = fakeWindows()
  const events = []
  class Page extends View {
    constructor(options) {
      super(options)
      this.webContents.focus = () => events.push('keyboard '+options.webPreferences.id)
    }
  }
  const one = createOneWindow({WebContentsView:Page, create:() => new BaseWindow({title:''}),
    changed:() => events.push('changed '+one.role()), closed:(page,behind) => events.push([page.role,behind?.role])})
  const page = (role,more) => one.page(role,{title:'Azaris '+role,webPreferences:{id:role},...more})
  return {one,natives,views,events,page}
}

test('there is no window before there is a page, and only one after that',() => {
  const {one,natives,events,page} = setup()
  assert.deepEqual([one.window(),one.front(),one.role(),one.onScreen(),one.isFocused()],[null,undefined,undefined,false,false])
  one.hide()
  const live = page('workspace'), cloud = page('cloud')
  assert.equal(natives.length,1)
  assert.equal(natives[0].visible,false,'making a page shows nothing')
  one.show(live)
  assert.deepEqual([live.isVisible(),cloud.isVisible(),natives[0].title],[true,false,'Azaris workspace'])
  one.show(cloud)
  assert.deepEqual([live.isVisible(),cloud.isVisible(),natives[0].title,natives.length],[false,true,'Azaris cloud',1])
  one.show(cloud)
  assert.deepEqual(events.filter(event => event.startsWith('changed')),['changed workspace','changed cloud'])
  assert.equal(events.at(-1),'keyboard cloud')
})

test('only the page in front is drawn, and every page has the size of the window',() => {
  const {one,natives,views,page} = setup()
  const live = page('workspace',{loadsFirst:true}), cloud = page('cloud')
  assert.deepEqual(views.map(view => view.shown),[true,false],'one that loads first is laid out, behind the rest')
  one.show(live)
  one.show(cloud)
  assert.deepEqual(views.map(view => view.shown),[false,true])
  natives[0].bounds = {x:0,y:0,width:900,height:600}
  natives[0].contentView.emit('bounds-changed')
  for (const view of views) assert.deepEqual(view.bounds,{x:0,y:0,width:900,height:600})
})

test('a minimized window comes back, and a hidden one can change page out of sight',() => {
  const {one,natives,page} = setup()
  const live = page('workspace'), cloud = page('cloud')
  one.show(live)
  natives[0].minimized = true
  assert.deepEqual([live.isVisible(),one.onScreen()],[false,false])
  one.show(cloud)
  assert.deepEqual([natives[0].minimized,cloud.isVisible()],[false,true])
  one.hide()
  one.select(live)
  assert.deepEqual([one.front(),natives[0].visible],[live,false])
})

test('full screen stays for the next page, and ends before the window hides',async () => {
  const {one,natives,page} = setup()
  const live = page('workspace'), cloud = page('cloud')
  one.show(live)
  natives[0].full = true
  one.show(cloud)
  assert.deepEqual([natives[0].full,cloud.isVisible()],[true,true])
  one.hide()
  assert.equal(natives[0].visible,true)
  await new Promise(setImmediate)
  assert.deepEqual([natives[0].full,natives[0].visible],[false,false])
  // Asked for again on its way out, it stays.
  one.show(cloud)
  natives[0].full = true
  one.hide()
  one.show(live)
  await new Promise(setImmediate)
  assert.deepEqual([natives[0].full,natives[0].visible],[false,true])
  one.hide()
  assert.equal(natives[0].visible,false)
})

test('when the page in front is gone it names the one before, and one behind says nothing',() => {
  const {one,natives,events,page} = setup()
  const live = page('workspace'), cloud = page('cloud'), heard = []
  live.on('closed',() => heard.push(live.isDestroyed()))
  one.show(live)
  one.show(cloud)
  events.length = 0
  cloud.destroy()
  cloud.destroy()
  assert.deepEqual([events,one.front(),natives[0].children.length],[[['cloud','workspace']],undefined,1])
  one.show(cloud)
  assert.equal(one.front(),undefined,'a page that is gone never comes back')
  one.show(page('cloud'))
  events.length = 0
  live.destroy()
  assert.deepEqual([events,heard],[[],[true]])
})

test('closing asks the page, destroying does not, and the window takes its pages along',() => {
  const {one,natives,views,events,page} = setup()
  const live = page('workspace'), cloud = page('cloud')
  one.show(live)
  views[0].dirty = true
  live.close()
  assert.equal(live.isDestroyed(),false)
  assert.equal(live.window,natives[0])
  events.length = 0
  one.destroy()
  assert.deepEqual([live.isDestroyed(),cloud.isDestroyed(),one.window(),one.front(),events],[true,true,null,undefined,[]])
  // Another page opens a new window.
  one.show(page('workspace'))
  assert.deepEqual([natives.length,natives[1].visible],[2,true])
})
