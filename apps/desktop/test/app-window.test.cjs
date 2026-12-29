'use strict'
const {test} = require('node:test')
const assert = require('node:assert/strict')
const {EventEmitter} = require('node:events')
const {existsSync, readFileSync} = require('node:fs')
const {join} = require('node:path')
const {createWindows} = require('../app-window.cjs')
const {pageURL, serve, servePages, registerScheme} = require('../app-protocol.cjs')
const {configuration, fuses} = require('../packaging.cjs')
const {verifyFuses} = require('../verify-package.cjs')

const desktop = join(__dirname,'..')
const fake = () => Object.assign(new EventEmitter(),{isDestroyed() { return !!this.gone }, close() { this.gone = true; this.emit('closed') }})

test('every window and page is listed by what it is, until it closes',() => {
  const events = []
  const windows = createWindows({changed:(...args) => events.push(args.join(' '))})
  const tools = ['approval','pairing','overlay','guide'].map(role => windows.add(fake(),role))
  assert.deepEqual(windows.list('cloud'),[])
  const live = windows.add(fake(),'workspace','live'), cloud = windows.add(fake(),'cloud'), child = windows.add(fake(),'cloud')
  assert.equal(windows.find('workspace','live'),live)
  assert.equal(windows.find('workspace','local'),undefined)
  assert.deepEqual(windows.list('cloud'),[cloud,child])
  live.close()
  assert.equal(windows.find('workspace','live'),undefined)
  child.close()
  assert.deepEqual(windows.list('cloud'),[cloud])
  for (const win of [cloud,...tools]) win.close()
  assert.equal(events.at(5),'cloud opened')
  assert.equal(events.filter(event => event.endsWith('closed')).length,7)
})

test('a window needs one known role',() => {
  const windows = createWindows()
  const win = windows.add(fake(),'approval')
  for (const role of [undefined,'','Cloud','constructor','__proto__']) assert.throws(() => windows.add(fake(),role),/role/)
  assert.throws(() => windows.add(win,'cloud'),/role/)
})

const response = async (path,method = 'GET',set = 'picker') => serve(set,{method,url:path})
test('the page scheme serves the listed files and nothing else',async t => {
  const base = 'azaris-app://picker/'
  const html = await response(pageURL('picker',{cloud:'production'}))
  assert.equal(pageURL('picker',{cloud:'production'}),base+'index.html?cloud=production')
  assert.equal(html.status,200)
  assert.equal(html.headers.get('content-type'),'text/html; charset=utf-8')
  assert.equal(await html.text(),readFileSync(join(desktop,'picker/index.html'),'utf8'))
  assert.equal((await response(base+'picker.js')).headers.get('content-type'),'text/javascript; charset=utf-8')
  for (const path of ['','/','main.cjs','package.json','preload.cjs','../main.cjs','%2e%2e/main.cjs','picker/index.html','index.html/','//index.html',
    'constructor','__proto__','toString']) assert.equal((await response(base+path)).status,404,path)
  for (const url of ['azaris-app://other/index.html','azaris-app://picker.evil/index.html','https://picker/index.html','file:///etc/hosts',undefined]) {
    assert.equal((await response(url)).status,404,url)
  }
  assert.equal((await response(base+'index.html','POST')).status,404)
  assert.equal((await response(base+'index.html','GET','constructor')).status,404)
  // Every local file the page names is served.
  const names = [...readFileSync(join(desktop,'picker/index.html'),'utf8').matchAll(/(?:src|href)="\.\/([^"]+)"/g)].map(m => m[1])
  assert.deepEqual(names.sort(),['azaris.svg','picker.js','style.css'])
  for (const name of names) {
    if (name === 'azaris.svg' && !existsSync(join(desktop,'dist/azaris.svg'))) t.diagnostic('dist/azaris.svg is built by prepare.mjs')
    else assert.equal((await response(base+name)).status,200,name)
  }
})

test('the scheme is standard and secure only, and handled once per session',() => {
  let schemes
  registerScheme({registerSchemesAsPrivileged:list => { schemes = list }})
  assert.deepEqual(schemes,[{scheme:'azaris-app',privileges:{standard:true,secure:true}}])
  const handled = []
  const session = {protocol:{isProtocolHandled:scheme => handled.includes(scheme),handle:scheme => handled.push(scheme)}}
  servePages(session,'picker')
  servePages(session,'picker')
  assert.deepEqual(handled,['azaris-app'])
  // The main process serves it to the welcome screen only.
  const main = readFileSync(join(desktop,'main.cjs'),'utf8')
  assert.equal(main.match(/servePages\(/g).length,1)
  assert.doesNotMatch(main,/loadFile|file:\/\//)
  assert.doesNotMatch(readFileSync(join(desktop,'cloud.cjs'),'utf8'),/servePages|azaris-app:/)
})

test('all eight fuses are set and read back',() => {
  assert.equal(Object.keys(fuses).length,8)
  assert.deepEqual(Object.keys(fuses).filter(name => fuses[name]).sort(),
    ['enableCookieEncryption','enableEmbeddedAsarIntegrityValidation','onlyLoadAppFromAsar'])
  for (const [mode,platform,arch] of [['release','darwin','arm64'],['preview','darwin','x64'],['preview','win32','x64'],['release','linux','x64']]) {
    assert.equal(configuration(mode,platform,arch).electronFuses,fuses)
  }
  const wire = states => ({...Object.fromEntries([...states].map((state,i) => [i,state.charCodeAt(0)])), version:'1'})
  const good = '010011001'
  verifyFuses(wire(good))
  verifyFuses(wire(good.slice(0,8)))
  for (let i = 0; i < 9; i++) {
    assert.throws(() => verifyFuses(wire(good.slice(0,i)+(good[i] === '1' ? '0' : '1')+good.slice(i+1))),/wrong Electron fuses/)
  }
  assert.throws(() => verifyFuses(wire(good.replace(/1$/,'r'))),/unreviewed fuse 8/)
  assert.throws(() => verifyFuses(wire(good+'0')),/unreviewed fuse 9/)
  assert.throws(() => verifyFuses(wire(good.slice(0,7))),/grantFileProtocol/)
  assert.throws(() => verifyFuses({...wire(good),version:'2'}),/fuses/)
})
