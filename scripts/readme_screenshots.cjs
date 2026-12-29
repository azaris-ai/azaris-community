// Repeatable README screenshot capture for Replay mode (a build with generic integration icons only).
// Setup for playwright-core is documented in docs/streaming.md.
//
// Usage from an extracted --generic-icons or --public-repo export after `make web`:
//   NODE_PATH="$rehearsal_tools/node_modules" node scripts/readme_screenshots.cjs
//
// Usage from a private checkout targeting an extracted generic-icons build:
//   NODE_PATH="$rehearsal_tools/node_modules" node scripts/readme_screenshots.cjs \
//     --app-root /path/to/extracted/azaris-community --out docs/images
'use strict'
const assert = require('node:assert/strict')
const { execFileSync, spawn } = require('node:child_process')
const { once } = require('node:events')
const { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } = require('node:fs')
const { createServer } = require('node:net')
const { tmpdir } = require('node:os')
const { join, resolve } = require('node:path')

let chromium
try { chromium = require('playwright-core').chromium }
catch { console.error('Install playwright-core as described in docs/streaming.md.'); process.exit(1) }

const repoRoot = resolve(__dirname, '..')
const replayLabel = 'Synthetic replay · No AI calls'
const button = (scope, name) => scope.getByRole('button', { name, exact: true })
const visible = locator => locator.waitFor({ state: 'visible' })
const hidden = locator => locator.waitFor({ state: 'hidden' })

function parseArgs(argv) {
  let appRoot = repoRoot
  let outDir = join(repoRoot, 'docs', 'images')
  let debug = false
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--app-root' && i + 1 < argv.length) {
      appRoot = resolve(argv[++i])
    } else if (arg === '--out' && i + 1 < argv.length) {
      outDir = resolve(argv[++i])
    } else if (arg === '--debug') {
      debug = true
    } else {
      throw new Error(`Unknown argument: ${arg}`)
    }
  }
  return { appRoot, outDir, debug }
}

function assertPublicIconsBuild(appRoot) {
  const iconFile = join(appRoot, 'apps/web/src/IntegrationIcon.tsx')
  const manifestFile = join(appRoot, 'apps/web/public/provider-notices/manifest.json')
  const distIndex = join(appRoot, 'apps/web/dist/index.html')

  for (const file of [iconFile, manifestFile]) {
    if (!existsSync(file)) {
      throw new Error(`Missing expected source file in app root: ${file}`)
    }
  }
  const iconSrc = readFileSync(iconFile, 'utf8')
  const manifest = JSON.parse(readFileSync(manifestFile, 'utf8'))
  const unlicensed = !Array.isArray(manifest.files) || manifest.files.some(
    entry => entry.status !== 'licensed-upstream' && (entry.status !== 'first-party-generic' || entry.depicts_third_party_brand !== false)
  )
  const remote = !iconSrc.includes('export const REMOTE_LOGO_BASE: string | undefined = undefined')

  if (remote || unlicensed) {
    throw new Error(
      'Refusing to capture screenshots from a tree with integration logos that have no recorded license. ' +
      'Export with `python3 -B scripts/source_candidate.py --public-repo OWNER/REPO <zip>`, ' +
      'extract into a temporary directory, build the web app there, and pass --app-root <dir>.'
    )
  }
  if (!existsSync(distIndex)) {
    throw new Error('Built web assets missing. Run `npm --prefix apps/web ci && npm --prefix apps/web run build` in the app root first.')
  }
}

async function withReplay(appRoot, tmp, run) {
  const binary = join(tmp, process.platform === 'win32' ? 'replay.exe' : 'replay')
  execFileSync('go', ['build', '-ldflags=-X main.desktopReplay=yes', '-o', binary, '.'], {
    cwd: join(appRoot, 'services/local'),
    env: { ...process.env, GOENV: 'off', GOPROXY: 'off', GOTOOLCHAIN: 'local', GOWORK: 'off', CGO_ENABLED: '0' },
  })
  const socket = createServer()
  socket.listen(0, '127.0.0.1')
  await once(socket, 'listening')
  const { port } = socket.address()
  socket.close()
  await once(socket, 'close')

  const child = spawn(binary, [], {
    cwd: tmp,
    env: { PORT: String(port), AZARIS_WEB_DIR: join(appRoot, 'apps/web/dist') },
    stdio: ['pipe', 'pipe', 'ignore'],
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

async function capture(origin, tmp, outDir) {
  mkdirSync(outDir, { recursive: true })
  const browser = await chromium.launch({
    headless: true,
    env: { HOME: tmp, TMPDIR: tmp, PATH: process.env.PATH },
    args: [
      '--no-proxy-server',
      '--disable-background-networking',
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
    ],
  })
  let blocked = 0
  let errors = 0
  try {
    const context = await browser.newContext({
      serviceWorkers: 'block',
      acceptDownloads: false,
      colorScheme: 'dark',
      viewport: { width: 1280, height: 800 },
      deviceScaleFactor: 2,
      reducedMotion: 'reduce',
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
    const status = await page.evaluate(() => fetch('/api/status').then(r => r.json()))
    assert.ok(status.mode === 'replay' && status.connected && !status.managed && !status.configured)
    await visible(button(page, replayLabel))

    const click = name => button(page, name).click()
    const go = name => page.locator('.fr-workspace').getByRole('link', { name, exact: true }).click()
    const message = page.getByRole('textbox', { name: 'Message', exact: true })
    const chat = page.getByRole('region', { name: 'Chat', exact: true })
    const answer = async text => {
      await visible(chat.getByRole('article').last().getByText(text, { exact: false }).first())
      await hidden(button(page, 'Stop'))
    }
    const snap = async filename => {
      const target = join(outDir, filename)
      await page.evaluate(() => document.fonts ? document.fonts.ready : Promise.resolve())
      await page.screenshot({ path: target, animations: 'disabled' })
      const size = statSync(target).size
      console.log(`Captured ${filename} (${(size / 1024).toFixed(1)} KB)`)
    }

    // Add a second fictional agent so multi-agent navigation is visible in the sidebar.
    await click('New agent or section')
    await page.getByRole('menuitem', { name: /^New agent/ }).click()
    await page.getByLabel('Agent name', { exact: true }).fill('Fern')
    await click('Create Fern')
    await visible(page.getByText('Say hello to Fern.', { exact: true }))
    await page.locator('[data-agent-id]').filter({ hasText: 'Atlas' }).getByRole('button').first().click()
    // The note that the agent was made would cover the page.
    await click('Dismiss')
    await hidden(page.locator('.ui-toast'))

    // 1. Hero screenshot: Chat with meeting-notes summary.
    await click('Summarize meeting notes')
    await answer('Willow Creek')
    await snap('chat-meeting-notes.png')

    // 2. Integrations dialog (generic-icon catalog in Replay).
    await click('Integrations')
    await visible(page.getByRole('dialog'))
    await visible(page.getByText('This is a demo. Set up your own workspace to connect apps.', { exact: false }))
    await snap('integrations.png')
    await page.keyboard.press('Escape')
    await hidden(page.getByRole('dialog'))

    // Run the bundled Store Briefing skill as a routine for Updates.
    await go('Routine')
    await page.getByRole('textbox', { name: 'Describe a routine', exact: true }).fill('/store-briefing')
    await click('Draft routine')
    await click('Create routine')
    await click('Edit')
    await page.getByLabel('Name', { exact: true }).fill('Morning sales')
    await click('Save changes')
    await visible(page.getByRole('listitem').getByText('Morning sales', { exact: true }))
    await click('Run now')
    await visible(page.getByText(/· had an update$/))

    // 3. Updates view showing the completed Morning sales routine run.
    await page.locator('.fr-workspace').getByRole('link', { name: /^Updates/ }).click()
    await visible(page.getByRole('listitem').filter({ hasText: 'Morning sales' }).getByText(/\$272/).first())
    await snap('updates-routines.png')

    // 4. A skill run in a new chat.
    await go('Chat')
    await click('New chat')
    await message.fill('/store')
    await page.getByRole('button', { name: /^\/store-briefing/ }).click()
    await click('Send')
    await answer('$272.00')
    await snap('chat-skill.png')
  } finally {
    await browser.close()
    assert.equal(blocked, 0, 'Replay tried to contact an external origin or open a WebSocket')
    assert.equal(errors, 0, 'Uncaught browser errors')
  }
}

async function main() {
  const { appRoot, outDir, debug } = parseArgs(process.argv.slice(2))
  try {
    assertPublicIconsBuild(appRoot)
    const tmp = mkdtempSync(join(tmpdir(), 'azaris-shots-'))
    try {
      await withReplay(appRoot, tmp, (origin, workTmp) => capture(origin, workTmp, outDir))
    } finally {
      rmSync(tmp, { recursive: true, force: true })
    }
  } catch (error) {
    if (debug) console.error(error)
    else console.error(error.message || 'Screenshot capture failed. Re-run with --debug for details.')
    process.exitCode = 1
  }
}

main()
