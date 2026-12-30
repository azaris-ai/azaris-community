// Which Azaris this copy is. Every name another program or a saved file depends
// on is here, and nowhere else.
//
// Decided once, from the release stamp electron-builder writes into the
// package.json inside app.asar (see packaging.cjs). Only the official Mac
// release has it. It takes the place of the hosted Mac app, so it keeps that
// app's names: a different one would sign people out, forget the paired Mac or
// ask for every macOS permission again. A source checkout, a preview, Windows
// and Linux are all Community. Never add a renderer, argument, environment or
// settings-file input.
'use strict'

const desktop = Object.freeze({
  official:true,
  appId:'ai.azaris.desktop',
  bundle:'Azaris Desktop',
  // app.name. Names the data folder and the keychain item that encrypts sessions.
  name:'Azaris',
  scheme:'azaris-desktop',
  partitions:Object.freeze({production:'persist:azaris-web', beta:'persist:community-cloud-beta'}),
  // The Cloud sign-in page picks the scheme to return on from the state's prefix.
  signin:Object.freeze({prefix:'', codePrefix:'p1_', minutes:15}),
  nativeHost:'ai.azaris.desktop',
  // The one Chrome extension that may connect through it. This one is in the
  // Chrome Web Store.
  extension:Object.freeze({id:'ipcfglfcahonhhlpimbaegjncjgiieag',
    url:'https://chromewebstore.google.com/detail/ipcfglfcahonhhlpimbaegjncjgiieag'}),
  // One folder and one latest-mac.yml for both Mac architectures. Copies people
  // already have look here, so it can't move.
  feed:'https://azaris-downloads.t3.tigrisfiles.io/desktop/updates',
  // The same builds, straight after each merge, for people who ask for them in
  // the app menu. A bucket of its own, so its key can't change the feed above.
  nightlyFeed:'https://azaris-nightly.t3.tigrisfiles.io/updates',
  // Permission only. Crash reports also need Mac access to be on (mac-access.cjs)
  // and an address, which only an official build is given.
  telemetry:true,
})

const community = mac => Object.freeze({
  official:false,
  appId:'ai.azaris.community',
  // On a Mac "Azaris.app" is the App Store app, and a copy built from source
  // must not replace the official "Azaris Desktop.app".
  bundle:mac ? 'Azaris Preview' : 'Azaris',
  name:'Azaris Community',
  scheme:'azaris-community',
  partitions:Object.freeze({production:'persist:community-cloud-prod', beta:'persist:community-cloud-beta'}),
  signin:Object.freeze({prefix:'community_', codePrefix:'community_', minutes:10}),
  nativeHost:mac ? 'ai.azaris.community' : null,
  // Built from apps/chrome-extension and loaded by hand. The key in its
  // manifest gives it this ID.
  extension:mac ? Object.freeze({id:'iojllhapadedncgnbjpphmeinjlbeppb', url:null}) : null,
  feed:null,
  telemetry:false,
})
const communityMac = community(true), communityOther = community(false)

/** The identity a packaged package.json gives, or Community for anything else. */
function stampedIdentity(platform, pkg) {
  if (platform !== 'darwin') return communityOther
  return pkg && Object.hasOwn(pkg,'azarisOfficialRelease') && pkg.azarisOfficialRelease === true ? desktop : communityMac
}

function resolveIdentity({isPackaged, platform, loadPackage}) {
  if (isPackaged !== true || platform !== 'darwin') return stampedIdentity(platform)
  let pkg
  try { pkg = loadPackage() } catch {}
  return stampedIdentity(platform,pkg)
}

// Call before any app.getPath, session or single-instance lock. Electron fixes
// the data folder on first use, and a later name change leaves it behind.
function applyIdentity(app, identity, platform) {
  if (app.name !== identity.name) app.setName(identity.name)
  // Windows shows notifications only for the ID on the installed shortcut.
  if (platform === 'win32' && app.isPackaged) app.setAppUserModelId(identity.appId)
}

module.exports = {resolveIdentity, stampedIdentity, applyIdentity}
