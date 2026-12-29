// Switches that let another program debug or script this app. The hosting
// service on a Mac trusts whatever carries this app's signature, so a released
// app refuses to start with them. The Electron fuses in packaging.cjs already
// turn --inspect off. This also covers Chromium's remote debugging, which would
// reach the Cloud window and its preload, and --js-flags.
'use strict'

const forbidden = [/^--inspect(-brk-node|-brk|-port|-publish-uid)?(=|$)/, /^--remote-debugging-(port|pipe|address)(=|$)/,
  /^--js-flags(=|$)/, /^--remote-allow-origins(=|$)/]

/** The first such switch, or null. argv[0] is the program itself. */
function forbiddenSwitch(argv = process.argv) {
  const found = argv.slice(1).find(arg => forbidden.some(pattern => pattern.test(arg)))
  return found ? found.split('=')[0] : null
}

module.exports = {forbiddenSwitch}
