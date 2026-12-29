// Offline browser rehearsal. Setup is documented in docs/streaming.md.
'use strict'
const assert = require('node:assert/strict')
const {execFileSync, spawn} = require('node:child_process')
const {once} = require('node:events')
const {existsSync, mkdtempSync, rmSync} = require('node:fs')
const {createServer} = require('node:net')
const {tmpdir} = require('node:os')
const {join, resolve} = require('node:path')
let chromium
try { chromium = require('playwright-core').chromium }
catch { console.error('Install playwright-core as described in docs/streaming.md.'); process.exit(1) }

const root = resolve(__dirname, '..')
const marker = 'Blue tulip rehearsal'
const replay = 'Synthetic replay · No AI calls'
const button = (scope, name) => scope.getByRole('button', {name, exact: true})
const visible = locator => locator.waitFor({state:'visible'})
const hidden = locator => locator.waitFor({state:'hidden'})

// The desktop Replay sidecar confirms that it owns the port before we navigate.
// Closing its stdin also ends the server if the rehearsal process disappears.
async function withReplay(tmp, run) {
  const binary = join(tmp, process.platform === 'win32' ? 'replay.exe' : 'replay')
  execFileSync('go', ['build', '-ldflags=-X main.desktopReplay=yes', '-o', binary, '.'], {
    cwd: join(root, 'services/local'),
    env: {...process.env, GOENV:'off', GOPROXY:'off', GOTOOLCHAIN:'local', GOWORK:'off', CGO_ENABLED:'0'},
  })
  const socket = createServer()
  socket.listen(0, '127.0.0.1')
  await once(socket, 'listening')
  const {port} = socket.address()
  socket.close()
  await once(socket, 'close')
  const child = spawn(binary, [], {
    cwd: tmp, env: {PORT:String(port), AZARIS_WEB_DIR:join(root,'apps/web/dist')},
    stdio:['pipe', 'pipe', 'ignore'],
  })
  const exited = once(child, 'exit')
  try {
    const [ready] = await Promise.race([once(child.stdout, 'data'), exited])
    assert.equal(String(ready).trim(), 'replay-ready')
    await run('http://127.0.0.1:' + port, tmp)
  } finally {
    child.stdin.end()
    await exited
  }
}

async function rehearse(origin, tmp) {
  const browser = await chromium.launch({
    headless:true,
    env: {HOME:tmp, TMPDIR:tmp, PATH:process.env.PATH},
    args:['--no-proxy-server', '--disable-background-networking',
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'],
  })
  let blocked = 0
  let errors = 0
  const status = page => page.evaluate(() => fetch('/api/status').then(r => r.json()))
  async function freshProfile() {
    const context = await browser.newContext({
      serviceWorkers:'block', acceptDownloads:false, viewport:{width:1440, height:900},
    })
    context.setDefaultTimeout(12000)
    await context.route('**/*', route => {
      if (new URL(route.request().url()).origin === origin) return route.continue()
      blocked++
      return route.abort()
    })
    await context.routeWebSocket('**/*', socket => { blocked++; return socket.close() })
    context.on('weberror', () => { errors++ })
    const page = await context.newPage()
    await page.goto(origin)
    const {mode, connected, managed, configured} = await status(page)
    assert.ok(mode === 'replay' && connected && !managed && !configured)
    await visible(button(page, replay))
    assert.equal(blocked, 0, 'Replay startup tried to contact an external origin or open a WebSocket')
    return page
  }
  try {
    const page = await freshProfile()
    const click = name => button(page, name).click()
    const go = name => page.locator('.fr-workspace').getByRole('link', {name, exact:true}).click()
    const agent = name => page.locator('[data-agent-id]').filter({hasText:name}).getByRole('button').first().click()
    const message = page.getByRole('textbox', {name:'Message', exact:true})
    const chat = page.getByRole('region', {name:'Chat', exact:true})
    const answer = async (text) => {
      await visible(chat.getByRole('article').last().getByText(text, {exact:false}).first())
      await hidden(button(page, 'Stop'))
    }
    const send = async text => { await message.fill(text); await click('Send') }
    await click(replay)
    await visible(page.getByText(replay, {exact:true}))
    await page.keyboard.press('Escape')
    await send(marker)
    await answer('Willow Creek')
    await click('New agent or section')
    await page.getByRole('menuitem', {name:/^New agent/}).click()
    await page.getByLabel('Agent name', {exact:true}).fill('Fern')
    await click('Create Fern')
    await visible(page.getByText('Say hello to Fern.', {exact:true}))
    assert.equal(await page.getByText(marker).count(), 0)
    await click('Summarize meeting notes')
    await answer('Willow Creek')
    await click('Who owns the second item?')
    await answer('owns item two')
    console.log('Passed Replay mode, sample conversation and separate agents.')

    await send('/ask')
    await visible(button(page,'Decisions'))
    await page.reload()
    await click('Decisions')
    await click('Send selection')
    await answer('You chose: Decisions')
    await send('Summarize the notes again')
    await message.fill('Who owns item two?')
    await click('Queue')
    await visible(button(page,'Remove queued message'))
    await answer('owns item two')
    await send('/approve')
    await visible(button(page,'Allow once'))
    await click('Stop')
    await answer('Not answered')
    await send('/interrupt')
    await answer('stopped before it finished')
    await send('/error')
    await answer('simulated failure')
    console.log('Passed resume, queue, approval cancellation and simulated failures.')

    await go('Files')
    await page.getByRole('navigation', {name:'File sections'}).getByText('Skills').click()
    await page.getByRole('button', {name:/^Operations/}).click()
    await click('store-briefing')
    await visible(page.getByRole('heading', {name:'Store Briefing', exact:true}))
    await go('Chat')
    await message.fill('/store')
    await page.getByRole('button', {name:/^\/store-briefing/}).click()
    await click('Send')
    await answer('$272.00')

    await go('Routine')
    await page.getByRole('textbox', {name:'Describe a routine', exact:true}).fill('/store-briefing')
    await click('Draft routine')
    await visible(page.getByText('Every weekday at 8:00 AM', {exact:true}))
    await click('Create routine')
    await click('Edit')
    await page.getByLabel('Name', {exact:true}).fill('Morning sales')
    await click('Save changes')
    await visible(page.getByRole('heading', {name:'Morning sales', exact:true}))
    await click('Run now')
    await visible(page.getByText(/· had an update$/))
    await visible(button(page, 'Open run'))
    await page.locator('.fr-workspace').getByRole('link', {name:/^Updates/}).click()
    await visible(page.getByRole('listitem').filter({hasText:'Morning sales'}).getByText(/\$272/).first())
    await go('Routine')
    await click('Pause')
    await visible(button(page, 'Resume'))
    await click('Delete')
    await click('Confirm delete')
    await hidden(button(page,'Run now'))
    console.log('Passed the skill in Files, in chat and in a routine, run now, pause and deletion.')

    await click('Integrations')
    await page.getByLabel('Search apps').fill('Gmail')
    await visible(page.getByRole('dialog').getByText('Gmail', {exact:true}))
    await visible(page.getByText('This is a demo. Set up your own workspace to connect apps.', {exact:false}))
    assert.equal(await page.locator('input[type=password]').count(), 0)
    await page.getByLabel('Search apps').fill('')
    await page.keyboard.press('Escape')
    await hidden(page.getByRole('dialog'))
    await go('Chat')
    await answer('$272.00')
    // Replay has no sign-in, so a second profile shares the agents and chats.
    const other = await freshProfile()
    await other.locator('[data-agent-id]').filter({hasText:'Fern'}).getByRole('button').first().click()
    await visible(other.getByRole('region', {name:'Chat', exact:true}).getByRole('article').last().getByText('$272.00', {exact:false}).first())
    await other.context().close()
    await page.reload()
    await answer('$272.00')
    // Deleting one agent's chat leaves the other agent's alone.
    await page.locator('[aria-label="Conversations"] button').filter({hasText:'Planning sync'}).click({button:'right'})
    await page.getByRole('menuitem', {name:'Delete', exact:true}).click()
    await hidden(page.locator('[aria-label="Conversations"] button').filter({hasText:'Planning sync'}))
    await page.reload()
    await agent('Fern')
    await visible(page.getByText('Say hello to Fern.', {exact:true}))
    await agent('Atlas')
    await visible(chat.getByText(marker, {exact:true}))
    console.log('Passed catalog search, a second browser, reload and deleting a chat.')
  } finally {
    await browser.close()
    assert.equal(blocked, 0, 'Replay tried to contact an external origin or open a WebSocket')
    assert.equal(errors, 0, 'Uncaught browser errors')
  }
  console.log('No external browser requests or WebSockets attempted.')
}

async function main() {
  assert.ok(existsSync(join(root, 'apps/web/dist/index.html')), 'Build the app with make web first')
  const tmp = mkdtempSync(join(tmpdir(), 'azaris-rehearsal-'))
  try { await withReplay(tmp, rehearse) }
  finally { rmSync(tmp, {recursive:true, force:true}) }
}

main().catch(error => {
  // Keep filesystem paths, URLs and page text out of a shared terminal.
  if (process.argv.includes('--debug')) console.error(error)
  else console.error('Rehearsal failed. Check docs/streaming.md and retry off camera with --debug.')
  process.exitCode = 1
})
