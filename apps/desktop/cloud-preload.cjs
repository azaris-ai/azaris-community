// The Cloud page's preload where there is no Mac access: Windows and Linux. The
// page gets one thing of the app, the way back to the workspace on this
// computer. mac/src/preload/webPreload.ts gives it the same on a Mac, and main
// checks the call (cloud-bridge.cjs).
const {contextBridge, ipcRenderer} = require('electron')

const flag = '--azaris-web-origin='
const origin = process.argv.find(arg => arg.startsWith(flag))?.slice(flag.length)

if (origin && globalThis.location?.origin === origin) {
  contextBridge.exposeInMainWorld('azarisDesktop',{place:{computer:() => ipcRenderer.invoke('web-place:computer')}})
}
