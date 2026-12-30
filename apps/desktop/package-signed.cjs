// This command prepares a local review bundle. Never publish from a build host.
'use strict'
const {execFileSync, spawnSync} = require('node:child_process')
const {existsSync, mkdtempSync, readFileSync, rmSync} = require('node:fs')
const {join, resolve} = require('node:path')
const {tmpdir} = require('node:os')
const {configuration, configuredParts, macApp, plan, presentFiles, requireMacAccess} = require('./packaging.cjs')
const {verifyPackage} = require('./verify-package.cjs')
const {keepsPermissions, macSigner} = require('./mac-signer.cjs')
const {writeReviewBundle} = require('./review-bundle.cjs')

const root = resolve(__dirname, '../..')
const env = process.env
const run = (cmd, ...args) => execFileSync(cmd, args, {stdio:'inherit'})
const capture = (cmd, ...args) => execFileSync(cmd, args, {encoding:'utf8'}).trim()
function requireSettings(...names) {
  for (const name of names) if (!env[name]) throw Error('Missing '+name)
}

function preflight(p) {
  if (!p.official) return
  if (capture('git','status','--porcelain')) throw Error('Use a clean checkout for a release')
  execFileSync(process.platform === 'win32' ? 'python' : 'python3', ['scripts/preflight.py','--release'], {cwd:root,stdio:'inherit'})
  if (p.platform === 'darwin') {
    requireSettings('APPLE_API_KEY','APPLE_API_KEY_ID','APPLE_API_ISSUER','AZARIS_REPORTS_DSN')
    if (!existsSync(env.APPLE_API_KEY)) throw Error('Missing Apple API key file')
  } else if (p.platform === 'win32') requireSettings('WIN_CSC_LINK','WIN_CSC_KEY_PASSWORD')
  else requireSettings('AZARIS_GPG_FINGERPRINT')
}

// codesign -d writes its details to stderr and what was asked for to stdout.
const signature = (binary, ...what) => spawnSync('codesign',['-d',...what,binary],{encoding:'utf8'})

function verifyMac(p, app) {
  // The app and every program in it that can run on its own.
  const inside = ['community/replay','azaris-helper',...(p.official && p.arch === 'arm64' ? ['host/azarisd','host/lima/bin/limactl'] : [])]
  let identity
  for (const binary of [app, ...inside.map(file => join(app,'Contents/Resources',file))]) {
    run('codesign','--verify','--strict','--deep',binary)
    const {status,stderr} = signature(binary,'-vvv')
    const signer = /^Authority=(Developer ID Application: .+)$/m.exec(stderr)?.[1]
    if (status !== 0 || !signer || (identity && identity !== signer) || !stderr.includes('(runtime)')) {
      throw Error('Expected the same Developer ID and hardened runtime for the app and every program in it')
    }
    identity = signer
  }
  if (!keepsPermissions(signature(app,'-r-').stdout,p.identity.appId,identity)) throw Error('The app has the wrong code requirement')
  if (p.official && p.arch === 'arm64') {
    const limactl = join(app,'Contents/Resources/host/lima/bin/limactl')
    if (!/^Identifier=ai\.azaris\.host\.limactl$/m.test(signature(limactl,'-vvv').stderr) ||
        !signature(limactl,'--entitlements','-','--xml').stdout.includes('com.apple.security.virtualization')) {
      throw Error('Lima lost the signature that lets it run a virtual machine')
    }
  }
  return identity
}

function verifyMacArtifacts(p, dir, installer, expected) {
  const app = join(dir, macApp(p))
  const signer = verifyMac(p,app)
  if (signer !== expected.authority) throw Error('Mac publisher does not match CSC_NAME')
  const resources = join(app,'Contents/Resources')
  run(process.execPath,'smoke.cjs',join(resources,'community'))
  const feed = join(resources,'app-update.yml')
  if (p.official) {
    const {eligibility} = require('./updater.cjs')
    const status = eligibility({
      isPackaged:true, platform:p.platform, arch:p.arch, version:p.version,
      pkg:configuration('release',p.platform,p.arch).extraMetadata,
      feedConfigText:readFileSync(feed,'utf8'),
    })
    if (!status.ok) throw Error('The packaged updater feed does not match the target')
  }
  run('codesign','--force','--timestamp','--sign',expected.hash,installer)
  if (p.official) {
    run('xcrun','stapler','validate',app)
    const scratch = mkdtempSync(join(tmpdir(),'azaris-zip-'))
    try {
      run('ditto','-xk',join(dir,p.stem+'.zip'),scratch)
      const unpacked = join(scratch,p.appName+'.app')
      if (verifyMac(p,unpacked) !== signer) throw Error('Update signer mismatch')
      run('xcrun','stapler','validate',unpacked)
      run('spctl','--assess','--type','execute',unpacked)
    } finally { rmSync(scratch,{recursive:true,force:true}) }
    const result = capture('xcrun','notarytool','submit',installer,'--wait','--output-format','json',
      '--key',env.APPLE_API_KEY,'--key-id',env.APPLE_API_KEY_ID,'--issuer',env.APPLE_API_ISSUER)
    if (JSON.parse(result).status !== 'Accepted') throw Error('DMG notarization failed')
    run('xcrun','stapler','staple',installer)
    run('xcrun','stapler','validate',installer)
    run('spctl','--assess','--type','open','--context','context:primary-signature',installer)
  }
  run('codesign','--verify','--strict',installer)
  run('hdiutil','verify',installer)
  // Signing the disk image invalidates electron-builder's original blockmap.
  rmSync(installer+'.blockmap',{force:true})
}

function verifyOther(p, installer) {
  if (p.platform === 'win32') {
    execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',
      'if ((Get-AuthenticodeSignature -LiteralPath $env:INSTALLER).Status -ne "Valid") { exit 1 }'],
      {env:{...env,INSTALLER:installer},stdio:'inherit'})
  } else {
    if (!/^[0-9a-f]{40,64}$/i.test(env.AZARIS_GPG_FINGERPRINT)) throw Error('Use a full GPG fingerprint')
    run('gpg','--batch','--armor','--detach-sign','--local-user',env.AZARIS_GPG_FINGERPRINT,installer)
    run('gpg','--verify',installer+'.asc',installer)
  }
}

async function build() {
  process.chdir(__dirname)
  const mode = process.argv[2]
  if (!['release','signed-preview'].includes(mode)) throw Error('Choose release or signed-preview')
  const p = plan(mode, process.platform, process.arch, require('./package.json').version)
  const config = configuration(mode, p.platform, p.arch)
  requireMacAccess(p, presentFiles(p, configuredParts(config), {built:false}))
  preflight(p)
  const expected = p.platform === 'darwin'
    ? macSigner(env.CSC_NAME, capture('security','find-identity','-v','-p','codesigning')) : null
  if (expected) config.mac.identity = expected.hash
  const commit = p.official ? capture('git','rev-parse','HEAD') : null
  const dir = resolve(p.output)
  if (existsSync(dir)) throw Error('Archive or remove the previous build first: '+p.output)
  // Build from this checkout, including the native Replay executable.
  run(process.execPath,env.npm_execpath,'--prefix',join(root,'apps/web'),'run','build')
  const goArch = p.arch === 'x64' ? 'amd64' : p.arch
  const goOS = p.platform === 'win32' ? 'windows' : p.platform
  if (capture('go','env','GOOS') !== goOS || capture('go','env','GOARCH') !== goArch) {
    throw Error('The Replay build must match the Electron platform and CPU')
  }
  run(process.execPath,'prepare.mjs',...(p.official ? ['--official'] : []))
  run(process.execPath,'smoke.cjs')
  const {build:packageApp} = require('electron-builder')
  await packageApp({publish:'never', config})
  await verifyPackage(p)
  const installer = join(dir,p.installer)
  if (p.platform === 'darwin') verifyMacArtifacts(p,dir,installer,expected)
  else verifyOther(p,installer)
  if (!p.official) {
    console.log('Developer ID preview only. No notarization, updates or publication.')
    return
  }
  if (capture('git','rev-parse','HEAD') !== commit || capture('git','status','--porcelain')) {
    throw Error('Source changed while packaging. Review the checkout and rebuild.')
  }
  const bundle = await writeReviewBundle(p, dir, commit)
  console.log('Review bundle ready in '+bundle+'. Nothing was published.')
}
build().catch(error => {
  // Never echo credentials from an external tool's arguments.
  console.error(error.cmd ? 'Desktop verification command failed.' : error.message)
  // Not process.exitCode: electron-builder's exit hook replaces it with 0.
  process.exit(1)
})
