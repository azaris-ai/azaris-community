// `npm start`: runs this checkout in Electron.
'use strict'
const {spawn} = require('node:child_process')
const {join} = require('node:path')
const {checkoutApp} = require('./checkout-app.cjs')
const {stampedIdentity} = require('./identity.cjs')

let program = require('electron')
if (process.platform === 'darwin') {
  try {
    program = checkoutApp({electron:join(program,'../../..'), version:require('electron/package.json').version,
      scheme:stampedIdentity('darwin').scheme})
  } catch (error) {
    console.error('Browser sign-in to Azaris Cloud won’t work in this run: '+error.message)
  }
}
const child = spawn(program,[__dirname,...process.argv.slice(2)],{stdio:'inherit'})
for (const signal of ['SIGINT','SIGTERM']) process.on(signal,() => child.kill(signal))
child.on('error',error => { console.error(error.message); process.exitCode = 1 })
child.on('close',code => { process.exitCode = code ?? 1 })
