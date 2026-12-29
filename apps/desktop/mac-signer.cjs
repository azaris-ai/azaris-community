'use strict'

// Resolve the exact approved Developer ID before electron-builder can sign
// or submit anything for notarization. Short name matches can be ambiguous.
function macSigner(name, identities) {
  if (!name || !/^[^"\r\n]+ \([A-Z0-9]{10}\)$/.test(name) || name.startsWith('Developer ID Application:')) {
    throw Error('Set CSC_NAME to the approved Mac publisher and team ID, e.g. Example LLC (ABCDEFGHIJ)')
  }
  const authority = 'Developer ID Application: ' + name
  const entries = [...identities.matchAll(/^\s*\d+\)\s+([A-Fa-f0-9]{40})\s+"([^"]+)"\s*$/gm)]
  const matches = entries.filter(([, , label]) => label === authority)
  if (matches.length !== 1) throw Error('Expected exactly one valid certificate for the approved Mac publisher')
  return {authority, hash: matches[0][1]}
}

// macOS remembers the permissions people gave an app by this requirement. With
// another identifier or team it would ask for every one of them again.
function keepsPermissions(requirement, appId, authority) {
  const team = / \(([A-Z0-9]{10})\)$/.exec(authority)?.[1]
  return Boolean(team) && requirement.includes('identifier "'+appId+'" and anchor apple generic') &&
    RegExp('certificate leaf\\[subject\\.OU\\] = "?'+team+'"?\\s*$').test(requirement)
}
module.exports = {keepsPermissions, macSigner}
