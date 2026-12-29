// The only file outside mac/ that knows the Mac module exists: the code that
// lets the owner's agents use this Mac. It is off until the owner says yes, and
// until then nothing of it is loaded.
//
// Agents in Cloud (createMacAccess) and agents in the workspace on this
// computer (createLocalAccess) are asked about apart, and each side keeps its
// own switches and folders. A yes to one is never a yes to the other.
//
// It loads only on a Mac, and only when one of these holds:
//   - this copy's own data folder already has a paired Mac, or this Mac
//     already runs agents;
//   - the owner accepted either offer, now or earlier.
// Deciding only reads files. Someone who turns on neither never gets a window,
// prompt, process, socket, file or request out of this.
'use strict'
const {existsSync, mkdirSync, readFileSync, renameSync, writeFileSync} = require('node:fs')
const {join} = require('node:path')

const code = join(__dirname,'dist/mac')
const acceptedFile = 'mac-access.json'
const localFolder = 'local-agents' // what the agents on this computer may use
// The hosting service is here once an owner has set it up. Official builds only.
const hostingSocket = '/Library/Application Support/Azaris Host/run/azarisd.sock'

function readJSON(file) {
  try {
    const value = JSON.parse(readFileSync(file,'utf8'))
    return value && typeof value === 'object' ? value : null
  } catch { return null }
}

/** Whether this copy already had Mac access, or its owner accepted it. */
function alreadyOn(folder, canHost, exists = existsSync) {
  if (readJSON(join(folder,acceptedFile))?.accepted === true) return true
  const state = readJSON(join(folder,'state.json'))
  if (!state) return false
  return Boolean(state.paired && typeof state.paired === 'object') || (canHost && exists(hostingSocket))
}

/** Remembers a yes. Kept before anything starts: if that fails, opening the app again tries once more. */
function accept(folder) {
  const file = join(folder,acceptedFile)
  writeFileSync(file+'.tmp',JSON.stringify({accepted:true})+'\n',{mode:0o600})
  renameSync(file+'.tmp',file)
}

const helper = (app, resourcesPath) => app.isPackaged ? join(resourcesPath,'azaris-helper') // Outside app.asar, because macOS can't run a program from inside it.
  : join(__dirname,'dist/mac-helper/azaris-helper')

/** Mac access for the agents in the workspace on this computer. */
function createLocalAccess({app, dialog, identity, platform, resourcesPath, exists = existsSync, load = () => require(join(code,'main.js'))}) {
  const included = platform === 'darwin' && exists(join(code,'main.js'))
  const folder = () => join(app.getPath('userData'),localFolder)
  let access = null, failed = false, asking = false

  async function start(host) {
    if (access || failed || !included) throw Error('Mac access cannot start')
    let starting
    try {
      starting = load().createLocalAccess({
        ...host, folder:folder(), appFolder:app.getPath('userData'), packaged:app.isPackaged,
        identity:{nativeHost:identity.nativeHost, extension:identity.extension}, helperPath:helper(app,resourcesPath),
      })
      await starting.start()
      access = starting
    } catch (error) {
      failed = true
      starting?.stop()
      throw error
    }
  }

  return {
    included,
    /** Start it with the app. */
    wanted:included && readJSON(join(folder(),acceptedFile))?.accepted === true,
    start,
    get running() { return access },
    /** What the workspace's page shows before it's on. */
    offer:() => ({off:true, ...(failed && {reason:'restart'})}),
    /** Asks in a dialog no page can draw or answer. */
    async turnOn(parent, begin) {
      if (access || failed || asking) return
      asking = true
      try {
        const {response} = await dialog.showMessageBox(...[parent,{
          type:'question', message:'Let the agents on this computer use this Mac?',
          detail:'Everything starts off. You choose which folders, apps and tools they can use, and macOS asks you before giving access to anything private.'+
            '\n\nWhat they read goes to the AI provider you chose for them. This is separate from what your Cloud agents can use.'+
            '\n\nAzaris then connects to its Chrome extension if you have it.',
          buttons:['Turn On','Cancel'], defaultId:1, cancelId:1,
        }].filter(Boolean))
        if (response !== 0) return
        mkdirSync(folder(),{recursive:true, mode:0o700})
        accept(folder())
        await begin()
      } catch (error) {
        console.error('Mac access for local agents did not start:',error?.message)
      } finally { asking = false }
    },
  }
}

function createMacAccess({app, dialog, identity, target, platform, arch, resourcesPath,
  exists = existsSync, load = () => require(join(code,'main.js'))}) {
  const included = platform === 'darwin' && exists(join(code,'main.js'))
  // The service and its login agent ship only in the official build for Apple silicon.
  const canHost = included && identity.official && arch === 'arm64'
  const folder = () => app.getPath('userData')
  let access = null, failed = false, asking = false

  const wanted = included && alreadyOn(folder(),canHost,exists)

  async function start(host, options) {
    if (access || failed || !included) throw Error('Mac access cannot start')
    let starting
    try {
      starting = load().createMacAccess({
        ...host, canHost, folder:folder(), target:target.name, version:app.getVersion(), packaged:app.isPackaged,
        identity:{official:identity.official, nativeHost:identity.nativeHost, extension:identity.extension},
        helperPath:helper(app,resourcesPath),
      })
      await starting.start(options)
      access = starting
    } catch (error) {
      failed = true
      starting?.stop()
      throw error
    }
  }

  // Only a build that may report, and only once Mac access is on. The address
  // is put in when an official build is made, so other builds have none.
  const watch = () => load().watchForCrashes({
    reports:identity.telemetry && app.isPackaged, version:app.getVersion(), environment:target.beta ? 'beta' : 'prod',
  })

  return {
    included,
    /** The Cloud window's preload. It gives the page only what main registered. */
    preload:included ? join(code,'web-preload.js') : null,
    /** Start it with the app. */
    wanted,
    /** As early as possible, so a crash while starting is seen too. */
    watch,
    start,
    /** The login agent's copy takes over; this one has to quit. */
    handOff:() => canHost && app.isPackaged && load().handOffToLoginAgent(),
    /** This launch follows an update nobody was at the Mac for. */
    quiet:() => load().takeSilentUpdateMark(folder()),
    /** What it offers the menus and windows, or null while it's off. */
    get running() { return access },

    /**
     * window.azarisDesktop.offer. signedIn() is main's own check of the Cloud
     * session. The page's word for it is never enough.
     */
    offer({signedIn, parent, turnOn}) {
      return {
        async get() {
          if (failed) return {available:false, reason:'restart'}
          return await signedIn() ? {available:true} : {available:false, reason:'signed-out'}
        },
        async accept() {
          if (asking || access || failed) return {ok:false, reason:failed ? 'restart' : 'busy'}
          asking = true
          try {
            if (!await signedIn()) return {ok:false, reason:'signed-out'}
            const before = readJSON(join(folder(),'state.json')) !== null
            const {response} = await dialog.showMessageBox(...[parent(),{
              type:'question', message:'Let your Cloud agents use this Mac?',
              detail:(before ? 'Your earlier choices for this Mac are used again. You can change them any time in Settings.'
                : 'Everything starts off. You choose which folders, apps and tools they can use, and macOS asks you before giving access to anything private.')+
                '\n\nAzaris then keeps running when you close its window, and connects to its Chrome extension if you have it.'+
                (identity.telemetry ? ' While this is on, the app sends Azaris reports about crashes and errors, without your files or chats.' : ''),
              buttons:['Turn On','Cancel'], defaultId:1, cancelId:1,
            }].filter(Boolean))
            if (response !== 0) return {ok:false, reason:'declined'}
            // The sign-in may have been cleared while the question was open.
            if (!await signedIn()) return {ok:false, reason:'signed-out'}
            accept(folder())
            watch()
            await turnOn()
            return {ok:true}
          } catch (error) {
            console.error('Mac access did not start:',error?.message)
            return {ok:false, reason:'failed'}
          } finally { asking = false }
        },
      }
    },
  }
}

module.exports = {createMacAccess, createLocalAccess, alreadyOn, acceptedFile, localFolder}
