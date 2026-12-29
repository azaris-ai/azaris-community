'use strict'
const {test} = require('node:test')
const assert = require('node:assert/strict')
const {EventEmitter} = require('node:events')
const {closePage, hurryAll, askToDiscard, waits} = require('../page-closing.cjs')

function setup(t, {dirty = false, hangs = false, visible = true} = {}) {
  let choice = 0, timer
  const asked = [], said = []
  t.mock.method(global,'setTimeout',(fn,ms) => { timer = {fn,ms}; return timer })
  t.mock.method(global,'clearTimeout',old => { if (old === timer) timer = undefined })
  const page = Object.assign(new EventEmitter(),{
    window:'the window', isDestroyed:() => !!page.gone, isVisible:() => visible,
    destroy() { page.gone = true; page.emit('closed') },
    close() {
      if (hangs) return
      if (dirty) {
        let discard = false
        askToDiscard({preventDefault:() => { discard = true }},page,{message:'Discard?',
          dialog:{showMessageBoxSync:(win,options) => { asked.push([win,options.message]); return choice }},
          show:() => said.push('shown'), kept:() => said.push('kept')})
        if (!discard) return
      }
      page.destroy()
    },
  })
  return {page,asked,said,choose:value => { choice = value },timer:() => timer}
}

test('a page with nothing to keep just closes',async t => {
  const {page,asked,timer} = setup(t)
  assert.equal(await closePage(page),true)
  assert.equal(await closePage(page),true,'also when it is gone already')
  assert.deepEqual([asked,timer(),page.listenerCount('closed')],[[],undefined,0])
})

test('unsaved work is asked about in its own window, brought forward first',async t => {
  const {page,asked,said,choose,timer} = setup(t,{dirty:true,visible:false})
  assert.equal(await closePage(page),false)
  assert.deepEqual([asked,said],[[['the window','Discard?']],['shown','kept']])
  assert.deepEqual([page.isDestroyed(),timer(),page.listenerCount('closed')],[false,undefined,0])
  choose(1)
  assert.equal(await closePage(page),true)
  assert.equal(said.filter(word => word === 'kept').length,1)
})

test('a window of its own comes forward too when it is minimized or not in use',async t => {
  const {page,said} = setup(t,{dirty:true})
  page.isFocused = () => false
  await closePage(page)
  page.isFocused = () => true
  await closePage(page)
  assert.deepEqual(said,['shown','kept','kept'])
})

test('a quiet close asks nobody and keeps the work',async t => {
  const {page,asked,said} = setup(t,{dirty:true,visible:false})
  assert.equal(await closePage(page,{quiet:true}),false)
  assert.deepEqual([asked,said,page.isDestroyed()],[[],['kept'],false])
})

test('a page that never answers stays, unless the app is quitting',async t => {
  const {page,timer} = setup(t,{hangs:true})
  const first = closePage(page)
  assert.equal(closePage(page),first,'asked once')
  assert.equal(timer().ms,waits.usual)
  timer().fn()
  assert.equal(await first,undefined)
  assert.equal(page.isDestroyed(),false)
  const forced = closePage(page,{force:true})
  assert.equal(timer().ms,waits.forced)
  timer().fn()
  assert.equal(await forced,true)
  assert.equal(page.isDestroyed(),true)
})

test('quitting shortens the wait of a restart that is asking already',async t => {
  const {page,timer} = setup(t,{hangs:true})
  const restart = closePage(page,{quiet:true})
  hurryAll()
  assert.equal(timer().ms,waits.forced)
  timer().fn()
  assert.equal(await restart,true)
  assert.equal(page.isDestroyed(),true)
})

test('quitting still lets a page keep its work',async t => {
  const {page} = setup(t,{dirty:true})
  assert.equal(await closePage(page,{force:true}),false)
  assert.equal(page.isDestroyed(),false)
})
