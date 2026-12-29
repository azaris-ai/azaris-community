// Bundles the Mac module into apps/desktop/dist/mac, which the app loads as
// one CommonJS file. Everything it needs at run time is bundled, so the
// packaged app ships no node_modules for it.
//
// Each build() also writes a metafile to dist/mac-meta. It never ships.
// scripts/mac_components.py reads it to name every npm package in the bundle.
import { build } from 'esbuild'
import { cpSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const desktop = fileURLToPath(new URL('../../', import.meta.url))
const src = 'mac/src'
const out = 'dist/mac'
const meta = join(desktop, 'dist/mac-meta')
for (const folder of [join(desktop, out), meta]) {
  rmSync(folder, { recursive: true, force: true })
  mkdirSync(folder, { recursive: true })
}

async function bundle(name, options) {
  const result = await build({
    absWorkingDir: desktop, bundle: true, metafile: true, logLevel: 'warning', legalComments: 'none', ...options,
  })
  writeFileSync(join(meta, name + '.json'), JSON.stringify(result.metafile))
}

// Where crash reports go. Only prepare.mjs --official passes the flag, so any
// other build has no address and can't send one (telemetry/crashReports.ts).
const reports = process.argv.includes('--official') ? process.env.AZARIS_REPORTS_DSN ?? '' : ''
if (process.argv.includes('--official') && !/^https:\/\/[0-9a-f]{16,}@[\w.-]+\/\d+$/.test(reports)) throw Error('Set AZARIS_REPORTS_DSN for an official build')

const node = { platform: 'node', format: 'cjs', target: 'node22' }

await bundle('main', {
  ...node,
  entryPoints: [src + '/index.ts'],
  outfile: out + '/main.js',
  // ws loads its two native add-ons in try/catch. Leave them out.
  external: ['electron', 'bufferutil', 'utf-8-validate'],
  define: { __AZARIS_REPORTS_DSN__: JSON.stringify(reports) },
})

// A sandboxed preload may only require electron, so each is one file.
// preload.js is for the module's own pages, web-preload.js for the Cloud window.
for (const [entry, file] of [['preload', 'preload'], ['webPreload', 'web-preload']]) {
  await bundle(file, { ...node, entryPoints: [`${src}/preload/${entry}.ts`], outfile: `${out}/${file}.js`, external: ['electron'] })
}

const pages = join(desktop, src, 'renderer')
await bundle('renderer', {
  entryPoints: readdirSync(pages).filter(f => f.endsWith('.ts') && !f.endsWith('.d.ts')).map(f => `${src}/renderer/${f}`),
  outdir: out + '/renderer', platform: 'browser', format: 'iife', target: 'chrome130',
})
for (const f of readdirSync(pages)) if (/\.(html|css)$/.test(f)) cpSync(join(pages, f), join(desktop, out, 'renderer', f))
// The permission guide shows the icon to drag into a Privacy list.
const icon = join(desktop, 'mac/resources/icon.png')
cpSync(icon, join(desktop, out, 'renderer', basename(icon)))
console.log('Built ' + out)
