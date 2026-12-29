// Compiles native/azaris-helper into dist/mac-helper/azaris-helper, one
// arm64 and x86_64 file. It ships in Resources, since macOS can't run a
// program from inside app.asar. Needs Xcode's command-line tools.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = fileURLToPath(import.meta.url)
const mac = fileURLToPath(new URL('../', import.meta.url))
const source = join(mac, 'native/azaris-helper')
const out = join(mac, '../dist/mac-helper')
const helper = join(out, 'azaris-helper')

if (process.platform !== 'darwin') {
  console.log('The Mac helper needs a Mac to build. Skipped.')
  process.exit(0)
}
const files = readdirSync(source).filter(f => f.endsWith('.swift')).map(f => join(source, f))
const newest = Math.max(...[here, ...files].map(f => statSync(f).mtimeMs))
if (existsSync(helper) && statSync(helper).mtimeMs > newest && !process.argv.includes('--force')) {
  console.log('dist/mac-helper/azaris-helper is up to date')
  process.exit(0)
}
rmSync(out, { recursive: true, force: true })
mkdirSync(out, { recursive: true })
const slices = ['arm64', 'x86_64'].map(arch => {
  const slice = helper + '-' + arch
  execFileSync('/usr/bin/swiftc', ['-O', '-target', arch + '-apple-macos12.0', '-o', slice, ...files], { stdio: 'inherit' })
  return slice
})
execFileSync('/usr/bin/lipo', ['-create', '-output', helper, ...slices], { stdio: 'inherit' })
for (const slice of slices) rmSync(slice)
console.log('Built dist/mac-helper/azaris-helper')
