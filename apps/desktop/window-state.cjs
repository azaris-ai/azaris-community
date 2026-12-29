// A window's size and place, in the data folder. window-state.json is the app's
// window, in the hosted Mac app's format, so it opens where that one was left.
// The offline demo has a file of its own.
'use strict'
const {existsSync, readFileSync, renameSync, rmSync, writeFileSync} = require('node:fs')
const {join} = require('node:path')

const minimum = {width:760, height:560}
const appFile = 'window-state.json'

/** A saved state worth using: real numbers, a sane size and a title bar on some screen. */
function usable(saved, screens) {
  const numbers = ['x','y','width','height'].map(key => saved?.[key])
  if (!numbers.every(Number.isFinite)) return
  const [x,y,width,height] = numbers
  if (width < minimum.width || height < minimum.height || width > 20_000 || height > 20_000) return
  const reachable = screens.some(area => Math.min(x+width,area.x+area.width)-Math.max(x,area.x) >= 100 &&
    Math.min(y+40,area.y+area.height)-Math.max(y,area.y) >= 20)
  if (reachable) return {x, y, width, height, maximized:saved.maximized === true}
}

function readState(folder, screens, name = appFile) {
  try { return usable(JSON.parse(readFileSync(join(folder,name),'utf8')),screens) } catch {}
}

function rememberState(win, folder, name = appFile) {
  const file = join(folder,name)
  let timer
  const save = () => {
    clearTimeout(timer)
    timer = undefined
    if (win.isDestroyed()) return
    // Losing the window's place is never worth an error.
    try {
      const temporary = file+'.'+process.pid+'.tmp'
      writeFileSync(temporary,JSON.stringify({...win.getNormalBounds(), maximized:win.isMaximized()}))
      renameSync(temporary,file)
    } catch {}
  }
  for (const event of ['resize','move','maximize','unmaximize']) {
    win.on(event,() => { clearTimeout(timer); timer = setTimeout(save,400) })
  }
  win.on('close',() => { if (timer) save() })
}

// Whether the app was last left in Cloud, so it opens there again. The file is
// there only then, and someone who never opens Cloud never gets it. With keep it
// stays and says no: only having seen Cloud's sign-in page isn't working there.
const cloudFile = folder => join(folder,'left-in-cloud')
function leftInCloud(folder) {
  try { return readFileSync(cloudFile(folder),'utf8') !== 'no' } catch { return false }
}
const leftElsewhere = folder => existsSync(cloudFile(folder)) && !leftInCloud(folder)
function rememberCloud(folder, inCloud, keep = false) {
  try {
    if (inCloud) { if (!leftInCloud(folder)) writeFileSync(cloudFile(folder),'') }
    else if (keep) { if (!leftElsewhere(folder)) writeFileSync(cloudFile(folder),'no') }
    else if (existsSync(cloudFile(folder))) rmSync(cloudFile(folder),{force:true})
  } catch {} // It opens in the other place then.
}

module.exports = {minimum, usable, readState, rememberState, leftInCloud, leftElsewhere, rememberCloud}
