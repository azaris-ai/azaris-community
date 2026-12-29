// The Cloud window's rules on their own. cloud.test.cjs checks that the window applies them.
const {test} = require('node:test')
const assert = require('node:assert/strict')
const {destination, resourceAllowed, browserUserAgent, connectReturn} = require('../cloud-policy.cjs')
const {cannotReach} = require('../offline-page.cjs')
const {usable} = require('../window-state.cjs')
const cloud = 'https://azaris.ai'

test('pages can load anything public and nothing on this computer or its network',() => {
  const local = ['127.0.0.1','127.8.9.1','127.1','0x7f000001','2130706433','017700000001','0.0.0.0','0','localhost','LOCALHOST.','api.localhost',
    '[::1]','[::]','[::ffff:127.0.0.1]','[::ffff:7f00:1]','10.0.0.1','172.16.0.1','172.31.255.255','192.168.0.1','[::ffff:192.168.0.1]',
    '169.254.169.254','100.64.0.1','100.127.255.254','198.18.0.1','224.0.0.1','255.255.255.255','[fc00::1]','[fd12:3456::1]','[fe80::1]','[ff02::1]',
    'router','printer.local','printer.local.','nas.lan','host.docker.internal','box.home.arpa']
  const open = ['example.org','1.1.1.1','8.8.8.8','172.15.0.1','172.32.0.1','100.63.0.1','100.128.0.1','192.167.1.1','[2606:4700::1111]',
    'localhost.example.org','127.0.0.1.example.org','local.example.com']
  for (const scheme of ['https','http','wss','ws']) {
    for (const host of local) assert.equal(resourceAllowed(scheme+'://'+host+':3212/x'),false,scheme+' '+host)
    for (const host of open) assert.equal(resourceAllowed(scheme+'://'+host+'/x'),true,scheme+' '+host)
  }
  for (const url of ['data:text/plain,x','blob:'+cloud+'/id','about:blank','about:srcdoc',
    // Without its own files the built-in PDF viewer stays blank.
    'chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/index.html','chrome://resources/js/load_time_data.js']) assert.equal(resourceAllowed(url),true,url)
  for (const url of ['file:///etc/hosts','azaris-app://picker/index.html','ftp://example.org','chrome://gpu','chrome://resources.evil/x',
    'chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/index.html','chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai.evil/x','https://a:b@example.org','x',undefined]) {
    assert.equal(resourceAllowed(url),false,String(url))
  }
})

test('sign-in goes through the app, and connecting an app goes straight to the browser',() => {
  const google = 'https://accounts.google.com/o/oauth2/v2/auth'
  for (const url of [google,google+'?redirect_uri=https%3A%2F%2Fproject.supabase.co%2Fauth%2Fv1%2Fcallback',
    google+'?redirect_uri=https%3A%2F%2Fauth.azaris.ai%2Fauth%2Fv1%2Fcallback','https://appleid.apple.com/auth/authorize',
    'https://auth.azaris.ai/auth/v1/authorize?provider=apple','https://project.supabase.co/auth/v1/authorize?provider=google']) {
    assert.equal(destination(url,cloud),'signin',url)
  }
  for (const url of [google+'?redirect_uri=https%3A%2F%2Fconnect.example.org%2Fcb',google+'?redirect_uri=nonsense',
    'https://slack.com/oauth/v2/authorize','https://accounts.google.com:444/','https://auth.azaris.ai/auth/v1/authorize?provider=github']) {
    assert.equal(destination(url,cloud),'external',url)
  }
})

test('the user agent only loses the names of this app and Electron',() => {
  const chrome = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.0.0 Safari/537.36'
  assert.equal(browserUserAgent(chrome),chrome)
  for (const name of ['azaris-community/0.6.5','Azaris Community/0.6.5']) {
    assert.equal(browserUserAgent(chrome.replace('Chrome',name+' Chrome').replace(' Safari',' Electron/44.0.0 Safari')),chrome)
  }
})

test('a connect link carries a result and nothing else',() => {
  const at = query => connectReturn('azaris-desktop://integrations/done'+query,'azaris-desktop')
  assert.equal(at(''),'/app/integrations')
  assert.equal(at('?status=error&provider=slack'),'/app/integrations?status=error&provider=slack')
  assert.equal(at('?status=other&provider=../x&path=/admin'),'/app/integrations')
  assert.equal(at('?message='+'a'.repeat(400)),'/app/integrations?message='+'a'.repeat(300))
  for (const query of ['/x','.evil','#x','?a b','?'+'a'.repeat(2048)]) assert.equal(at(query),undefined,query)
  for (const raw of [undefined,'azaris-desktop://signin?x','azaris-community://integrations/done']) assert.equal(connectReturn(raw,'azaris-desktop'),undefined)
})

test('only a real connection failure counts as offline',() => {
  for (const code of [-2,-7,-21,-102,-105,-106,-118,-501]) assert.equal(cannotReach(code),true)
  for (const code of [0,-3,-20,undefined,'-106']) assert.equal(cannotReach(code),false)
})

test('a saved window must be a sane size with its title bar in reach',() => {
  const screens = [{x:0,y:25,width:1440,height:875},{x:-1920,y:0,width:1920,height:1080}]
  const base = {x:100,y:100,width:1000,height:700}
  assert.deepEqual(usable(base,screens),{...base,maximized:false})
  assert.ok(usable({...base,x:-1800},screens))
  for (const change of [{x:1400},{y:890},{y:-100},{x:NaN},{y:'0'},{width:759},{height:559},{width:1e6},{x:undefined}]) {
    assert.equal(usable({...base,...change},screens),undefined,JSON.stringify(change))
  }
  assert.equal(usable(base,[]),undefined)
})
