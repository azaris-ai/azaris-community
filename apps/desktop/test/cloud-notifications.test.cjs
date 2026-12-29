const {test} = require('node:test')
const assert = require('node:assert/strict')
const {EventEmitter} = require('node:events')
const {cleanBadge, cleanNotification, createNotifier} = require('../cloud-notifications.cjs')

test('a notification from the page is checked, folded to one line and capped',() => {
  assert.deepEqual(cleanNotification({title:' Alfred ',body:'Done.\n\nHere it is',tag:'a\nb'}),{title:'Alfred',body:'Done. Here it is',tag:'a\nb'})
  for (const bad of [null,'hi',{title:'x',body:1,tag:'t'},{title:'  ',body:'',tag:'t'},{title:'x',body:'',tag:''},{title:'x',body:'',tag:'t'.repeat(201)}]) {
    assert.equal(cleanNotification(bad),null)
  }
  const long = cleanNotification({title:'t'.repeat(500),body:'b'.repeat(5000),tag:'t'})
  assert.deepEqual([long.title.length,long.body.length,long.body.at(-1)],[120,300,'…'])
})

test('the badge is a whole number from 0, capped',() => {
  for (const [raw,shown] of [[3,3],[2.7,2],[-1,0],[NaN,0],['4',0],[1e9,9999]]) assert.equal(cleanBadge(raw),shown)
})

test('a click hands back the page’s own tag, and a newer one replaces the old',() => {
  const made = [], opened = [], badges = []
  class Notification extends EventEmitter {
    static supported = true
    static isSupported() { return Notification.supported }
    constructor(options) { super(); this.options = options; made.push(this) }
    show() { this.shown = true }
    close() { this.closed = true; this.emit('close') }
  }
  const notifier = createNotifier({app:{setBadgeCount:n => badges.push(n)},Notification,opened:tag => opened.push(tag)})
  assert.equal(notifier.show({title:'Alfred',body:'One',tag:'c1',icon:'https://example.org/x.png'}),true)
  assert.deepEqual(made[0].options,{title:'Alfred',body:'One'})
  assert.equal(notifier.show({title:'Alfred',body:'Two',tag:'c1'}),true)
  assert.deepEqual([made[0].closed,made[1].shown],[true,true])
  made[1].emit('click')
  assert.deepEqual(opened,['c1'])
  assert.equal(notifier.show({title:'Alfred'}),false)
  Notification.supported = false
  assert.equal(notifier.show({title:'Alfred',body:'Three',tag:'c1'}),false)
  assert.equal(made.length,2)
  notifier.setBadge('many')
  assert.deepEqual(badges,[0])
})
