// Package only the Community web build, the Replay binary, and the tracked
// source files needed by Docker. Never copy a checkout or runtime profile.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Resvg } from '@resvg/resvg-js'
import { dockIcon, nightlyLogo } from './icons.mjs'
import { runtimeFiles } from './runtime-files.cjs'
import { sourceLabel } from './runtime.cjs'

const root = fileURLToPath(new URL('../../', import.meta.url))
const official = process.argv.includes('--official')
execFileSync(process.execPath, [join(root, 'scripts/check-ui.mjs')], {cwd:root,stdio:'inherit'})
execFileSync(process.platform === 'win32' ? 'python' : 'python3',
  ['-B','scripts/third_party.py','--check'], {cwd:root,stdio:'inherit'})
// Before the notices, which list what these builds contain.
if (process.platform === 'darwin') {
  // Running agents on the Mac needs Apple silicon and an official build.
  const hosting = official && process.arch === 'arm64' ? ['build-host.mjs'] : []
  for (const script of ['build.mjs','build-helper.mjs',...hosting]) {
    execFileSync(process.execPath, [join(root,'apps/desktop/mac/scripts',script),...(official ? ['--official'] : [])],
      {cwd:join(root,'apps/desktop'),stdio:'inherit'})
  }
}
const out = join(root, 'apps/desktop/dist/resources')
rmSync(out, {recursive:true, force:true})
mkdirSync(out, {recursive:true})
// Electron 44 installs its platform archive lazily. Resolve the locked
// distribution before collecting the matching Chromium notices.
execFileSync(process.execPath, [join(root, 'apps/desktop/node_modules/electron/install.js')], {stdio:'inherit'})
// Bind the binary and its license to the same toolchain on every build host.
const goEnv = {...process.env, GOTOOLCHAIN:'go1.26.10', CGO_ENABLED:'0'}
const goRoot = execFileSync('go',['env','GOROOT'],{cwd:join(root,'services/local'),env:goEnv,encoding:'utf8'}).trim()
execFileSync(process.platform === 'win32' ? 'python' : 'python3', [
  '-B',join(root,'scripts/desktop_notices.py'),join(out,'notices'),goRoot,
  ...(official ? ['--official'] : []),
], {cwd:root,stdio:'inherit'})
if (process.platform === 'darwin') {
  cpSync(join(root,'apps/desktop/notices/mac'), join(out,'notices/mac'), {recursive:true})
}
const web = join(root, 'apps/web')
const logo = readFileSync(join(web, 'public/azaris.svg'), 'utf8')
writeFileSync(join(out, 'icon.png'), new Resvg(logo, {fitTo:{mode:'width',value:1024}}).render().asPng())
if (process.platform === 'darwin') {
  const icons = join(out, '..', 'azaris.iconset')
  mkdirSync(icons, {recursive:true})
  for (const size of [16,32,128,256,512]) {
    for (const scale of [1,2]) {
      const file = 'icon_'+size+'x'+size+(scale === 2 ? '@2x' : '')+'.png'
      writeFileSync(join(icons,file), dockIcon(logo,size*scale))
    }
  }
  // What the running app puts in the Dock (labelApp in main.cjs).
  writeFileSync(join(out,'dock.png'), dockIcon(logo,1024))
  writeFileSync(join(out,'dock-nightly.png'), dockIcon(nightlyLogo(logo),1024))
  execFileSync('iconutil',['-c','icns',icons,'-o',join(out,'..','icon.icns')])
}
const app = join(root, 'apps/desktop/dist')
writeFileSync(join(app, 'azaris.svg'), logo)
cpSync(join(web, 'dist'), join(out, 'web'), {recursive:true})
const exe = process.platform === 'win32' ? 'replay.exe' : 'replay'
execFileSync('go', ['build','-trimpath','-buildvcs=false','-ldflags=-s -w -X main.desktopReplay=yes','-o',join(out, exe),'.'],
  {cwd:join(root,'services/local'), stdio:'inherit', env:goEnv})

const context = join(out, 'runtime')
const tracked = execFileSync('git',['ls-files','-z'],{cwd:root,encoding:'utf8'}).split('\0')
// Two builds can share a version, so the workspace also carries what it was
// built from. The app compares the two when it opens one that already runs.
const source = createHash('sha256')
for (const file of runtimeFiles(tracked).sort()) {
  cpSync(join(root,file),join(context,file))
  source.update(file+'\0').update(createHash('sha256').update(readFileSync(join(context,file))).digest())
}
for (const kind of ['local','live']) {
  const file = join(context,'compose.'+kind+'.yaml')
  let yaml = readFileSync(file,'utf8').replace(/^name: azaris-community-/m,'name: azaris-community-desktop-')
    .replace('image: azaris-community-'+kind+':local','image: azaris-community-desktop-'+kind+':local')
  if (kind === 'live') {
    yaml = yaml.replace('127.0.0.1:3210:3210','127.0.0.1:3212:3212').replace('    environment:\n','    environment:\n      PORT: "3212"\n')
    yaml = yaml.replace('image: azaris-community-computer:local','image: azaris-community-desktop-computer:local')
    const image = '    image: azaris-community-desktop-live:local\n'
    if (!yaml.includes(image)) throw Error('Check the Live image')
    const memory = '    image: azaris-community-desktop-memory:local\n'
    yaml = yaml.replace('    image: azaris-community-memory:local\n',memory)
    if (!yaml.includes(memory)) throw Error('Check the memory image')
    const labels = '    labels:\n      '+sourceLabel+': "'+source.digest('hex')+'"\n'
    yaml = yaml.replace(image,image+labels).replace(memory,memory+labels)
    if (!yaml.includes('azaris-community-desktop-computer:local')) throw Error('Check the agents’ computer image')
    if (!yaml.includes('127.0.0.1:3212:3212') || !yaml.includes('PORT: "3212"')) throw Error('Check Live port mapping')
  }
  if (!yaml.includes('name: azaris-community-desktop-'+kind)) throw Error('Missing desktop Compose project')
  writeFileSync(file,yaml)
}
