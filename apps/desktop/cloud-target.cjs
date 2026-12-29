// Which Azaris Cloud this build opens. Decided once, when the app is packaged.
//
// Every build opens production, including a source checkout, except the internal
// Developer ID preview. That one stamps azarisCloudTarget: 'beta' into the
// package.json inside app.asar (see packaging.cjs). A development checkout never
// reads the stamp. Anything absent or malformed is production. Never add a
// renderer, argument, environment or settings-file input.
'use strict'

const targets = Object.freeze({
  beta: Object.freeze({name:'beta', origin:'https://beta.azaris.ai', beta:true, importProfiles:true}),
  // The hosted profile import exists only on beta. cloud.cjs enforces this too.
  production: Object.freeze({name:'production', origin:'https://azaris.ai', beta:false, importProfiles:false}),
})

function cloudTarget({isPackaged, loadPackage}) {
  if (isPackaged !== true) return targets.production
  let pkg
  try { pkg = loadPackage() } catch { return targets.production }
  return pkg && Object.hasOwn(pkg,'azarisCloudTarget') && pkg.azarisCloudTarget === 'beta'
    ? targets.beta : targets.production
}

module.exports = {cloudTarget, targets}
