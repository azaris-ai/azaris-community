const {test} = require('node:test')
const assert = require('node:assert/strict')
const {EventEmitter} = require('node:events')
const {readFileSync} = require('node:fs')
const {join} = require('node:path')
const {runInNewContext} = require('node:vm')

const desktop = join(__dirname, '..')
const read = file => readFileSync(join(desktop, file), 'utf8')
const tick = () => new Promise(resolve => setImmediate(resolve))

function mountPicker({check = async () => 'setup', open = async () => ({}), cancel = async () => {}, hidden = false, search = ''} = {}) {
  const attributes = new Map()
  const button = {
    dataset: {mode: 'live', state: 'checking'}, disabled: false, focused: 0, textContent: '',
    focus() { this.focused++ },
    setAttribute: (name, value) => attributes.set(name, value),
    removeAttribute: name => attributes.delete(name),
  }
  const status = {textContent: '', className: ''}
  const count = {textContent: '', hidden: true}, stop = {hidden: true}
  const listeners = {}
  const intervals = []
  const calls = {check: [], open: [], cancel: []}
  const ui = {button, status, count, stop, attributes, intervals, calls, betaLabel: true, dockerLink: true}
  runInNewContext(read('picker/picker.js'), {
    URLSearchParams,
    setInterval: (fn, ms) => intervals.push({fn, ms}),
    document: {
      hidden,
      querySelector: sel => sel === '[role=status]' ? status : sel === 'button[data-mode]' ? button : sel === '.count' ? count : sel === '.cancel' ? stop
        : sel === '.docker' ? {remove() { ui.dockerLink = false }} : sel === '[data-cloud-beta]' ? {remove() { ui.betaLabel = false }} : assert.fail(sel),
      addEventListener() {},
    },
    window: {
      location: {search},
      workspaces: {
        check: mode => { calls.check.push(mode); return check(mode) },
        open: mode => { calls.open.push(mode); return open(mode) },
        cancel: mode => { calls.cancel.push(mode); return cancel(mode) },
      },
      addEventListener: (type, fn) => { listeners[type] = fn },
    },
    fetch: () => assert.fail('picker must never call fetch'),
  })
  ui.focusWindow = async () => { listeners.focus(); await tick() }
  return ui
}

test('the welcome screen offers one workspace, Docker and a Cloud account under a strict CSP', () => {
  const html = read('picker/index.html')
  const css = read('picker/style.css')
  assert.ok(html.includes('content="default-src \'none\'; style-src \'self\'; img-src \'self\'; script-src \'self\'"'))
  assert.doesNotMatch(html, /<style\b|\son\w+=|\sstyle=/i)
  assert.doesNotMatch(css, /@import|url\(/i)
  assert.deepEqual([...html.matchAll(/data-mode="([^"]+)"/g)].map(m => m[1]), ['live'])
  assert.doesNotMatch(html, /replay|\blocal\b/i)
  assert.deepEqual([...html.matchAll(/<a\b[^>]*href="([^"]+)" target="_blank" rel="noopener noreferrer"/g)].map(m => m[1]),
    ['https://www.docker.com/products/docker-desktop/', '#cloud/signup', '#cloud/signin'])
  assert.ok(html.includes('role="status" aria-live="polite"'))
  for (const rule of ['color-scheme: dark', 'prefers-reduced-motion: reduce', ':focus-visible']) assert.ok(css.includes(rule))
})

test('Cloud says beta unless the main process loaded the page for production', () => {
  for (const search of ['', '?cloud=beta', '?cloud=Production', '?other=production']) {
    assert.equal(mountPicker({search}).betaLabel, true, search)
  }
  assert.equal(mountPicker({search: '?cloud=production'}).betaLabel, false)
})

test('Docker is only asked for when the app doesn’t bring it', () => {
  const without = mountPicker({search: '?cloud=production'}), included = mountPicker({search: '?docker=included'})
  assert.equal(without.dockerLink, true)
  assert.match(without.status.textContent, /Needs Docker Desktop/)
  assert.equal(included.dockerLink, false)
  assert.equal(included.status.textContent, 'The first setup downloads several GB and can take a while.')
})

test('loading the screen never starts anything', async () => {
  const ui = mountPicker()
  await tick()
  assert.deepEqual(ui.calls, {check: ['live'], open: [], cancel: []})
  assert.equal(ui.button.textContent, 'Get started')
  assert.match(ui.status.textContent, /Docker Desktop.*several GB/)
  assert.equal(ui.intervals[0].ms, 5000)
})

test('a workspace that was stopped is started, not set up',async () => {
  const ui = mountPicker({check: async () => 'stopped', open: () => new Promise(() => {})})
  await tick()
  assert.equal(ui.button.textContent, 'Start Azaris')
  assert.match(ui.status.textContent, /isn’t running/)
  void ui.button.onclick()
  assert.equal(ui.button.textContent, 'Starting…')
})

test('setup locks the button, explains the wait and ignores a second click', async () => {
  let finish
  const ui = mountPicker({open: () => new Promise(resolve => { finish = resolve })})
  await tick()
  const click = ui.button.onclick()
  await ui.button.onclick()
  await ui.focusWindow()
  assert.deepEqual(ui.calls.open, ['live'])
  assert.equal(ui.button.disabled, true)
  assert.equal(ui.attributes.get('aria-busy'), 'true')
  assert.equal(ui.button.textContent, 'Setting up…')
  assert.match(ui.status.textContent, /several minutes.*Keep this window open/)
  finish({})
  await click
  await tick()
  assert.equal(ui.button.disabled, false)
  assert.equal(ui.attributes.has('aria-busy'), false)
  assert.equal(ui.status.className, 'status')
})

test('an update shows until it ends, whoever started it', async () => {
  let state = {working: 'update', minutes: 0, steps: 0, quiet: false, canStop: true}
  const ui = mountPicker({check: async () => state})
  await tick()
  assert.equal(ui.button.textContent, 'Updating…')
  assert.equal(ui.button.disabled, true)
  assert.match(ui.status.textContent, /Updating Azaris/)
  assert.equal(ui.count.textContent, 'Just started')
  await ui.button.onclick()
  assert.deepEqual(ui.calls.open, [])
  state = {...state, minutes: 3, steps: 14, quiet: true}
  await ui.intervals[0].fn()
  assert.equal(ui.count.textContent, '3 min so far · 14 steps done · waiting for a download')
  assert.equal(ui.stop.hidden, false)
  ui.stop.onclick()
  assert.deepEqual([ui.stop.hidden, ui.calls.cancel], [true, ['live']])
  state = 'running'
  await ui.intervals[0].fn()
  assert.equal(ui.button.textContent, 'Open Azaris')
  assert.deepEqual([ui.button.disabled, ui.count.hidden, ui.stop.hidden], [false, true, true])
})

test('a setup from this window shows how far it is, and one that was canceled can start again', async () => {
  let state = 'setup', finish
  const ui = mountPicker({check: async () => state, open: () => new Promise(resolve => { finish = resolve })})
  await tick()
  const click = ui.button.onclick()
  state = {working: 'setup', minutes: 1, steps: 1, quiet: false, canStop: true}
  await ui.intervals[0].fn()
  assert.equal(ui.button.textContent, 'Setting up…')
  assert.equal(ui.count.textContent, '1 min so far · 1 step done')
  state = 'setup'
  await ui.intervals[0].fn()
  assert.deepEqual([ui.button.disabled, ui.count.hidden], [true, true])
  finish({})
  await click
  await tick()
  assert.deepEqual([ui.button.textContent, ui.button.disabled, ui.stop.hidden], ['Get started', false, true])
})

test('a stale check cannot replace the setup state', async () => {
  let answer
  const ui = mountPicker({check: () => new Promise(resolve => { answer = resolve }), open: () => new Promise(() => {})})
  void ui.button.onclick()
  answer('running')
  await tick()
  assert.equal(ui.button.dataset.state, 'opening')
})

test('failures stay visible until the workspace runs', async () => {
  let state = 'setup'
  const ui = mountPicker({check: async () => state, open: async () => ({error: 'Start Docker Desktop, then try again.'})})
  await tick()
  await ui.button.onclick()
  await tick()
  await ui.intervals[0].fn()
  assert.equal(ui.status.textContent, 'Start Docker Desktop, then try again.')
  assert.equal(ui.status.className, 'status error')
  assert.equal(ui.button.textContent, 'Try again')
  assert.equal(ui.button.focused, 1)
  state = 'running'
  await ui.focusWindow()
  assert.equal(ui.status.className, 'status')
  assert.equal(ui.button.textContent, 'Open Azaris')
})

test('a busy port and rejected requests give plain errors', async () => {
  const busy = mountPicker({check: async () => { throw Error('in use') }})
  await tick()
  assert.match(busy.status.textContent, /port 3212/)
  for (const [message, expected] of [["Error invoking remote method 'community:open': Error: Port 3212 is in use.", 'Port 3212 is in use.'],
    ['', 'Azaris could not start. Quit the app and try again.']]) {
    const ui = mountPicker({open: async () => { throw Error(message) }})
    await ui.button.onclick()
    assert.equal(ui.status.textContent, expected)
  }
})

test('a port that is not answering yet clears by itself', async () => {
  let state = 'waiting'
  const ui = mountPicker({check: async () => state})
  await tick()
  assert.match(ui.status.textContent, /isn’t answering yet/)
  assert.equal(ui.button.textContent, 'Try again')
  state = 'running'
  await ui.intervals[0].fn()
  await tick()
  assert.equal(ui.button.textContent, 'Open Azaris')
})

test('a hidden screen does not poll', async () => {
  const ui = mountPicker({hidden: true})
  await ui.intervals[0].fn()
  assert.deepEqual(ui.calls.check, [])
})

test('a focus request selects the button without opening anything', () => {
  let focused = 0
  const ipcRenderer = Object.assign(new EventEmitter(), {invoke: () => assert.fail('focus must never invoke IPC')})
  runInNewContext(read('picker/preload.cjs'), {
    require: () => ({ipcRenderer, contextBridge: {exposeInMainWorld() {}}}),
    document: {querySelectorAll: () => [{dataset: {mode: 'live'}, focus: () => { focused++ }}]},
  })
  for (const mode of ['live', 'replay', 'unknown']) ipcRenderer.emit('community:focus-mode', {}, mode)
  assert.equal(focused, 1)
})
