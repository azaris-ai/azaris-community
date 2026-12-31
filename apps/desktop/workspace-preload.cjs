// The few things a local workspace page may ask of the app: show a
// notification, put a count on the Dock icon, restart into an update, choose
// regular or nightly updates, open this workspace in the browser, open
// Azaris Cloud and read its price, and, on a Mac, show what its agents may use there.
// Anything that gives them more is asked in a dialog of the app's. It exists only on the workspace's own address,
// in its top frame, and main checks every call again (workspace-bridge.cjs).
const {contextBridge, ipcRenderer} = require('electron')

const flag = '--azaris-workspace='
const base = process.argv.find(arg => arg.startsWith(flag))?.slice(flag.length)

if (base && globalThis.location?.origin === base) {
  const listen = channel => callback => {
    const heard = (_event,value) => callback(value)
    ipcRenderer.on(channel,heard)
    return () => { ipcRenderer.removeListener(channel,heard) }
  }
  const mac = (name) => (...args) => ipcRenderer.invoke('workspace:mac',name,...args)
  contextBridge.exposeInMainWorld('azarisDesktop',{
    updates:{
      get:() => ipcRenderer.invoke('workspace:update'),
      onChange:listen('workspace:update-changed'),
      install:() => ipcRenderer.invoke('workspace:install'),
      channel:() => ipcRenderer.invoke('workspace:channel'),
      onChannel:listen('workspace:channel-changed'),
      setNightly:on => ipcRenderer.invoke('workspace:nightly',on),
    },
    cloud:{
      known:() => ipcRenderer.invoke('workspace:cloud','known'),
      offer:() => ipcRenderer.invoke('workspace:cloud','offer'),
      open:intent => ipcRenderer.invoke('workspace:cloud','open',intent),
    },
    openInBrowser:() => ipcRenderer.invoke('workspace:browser'),
    notifications:{
      show:note => ipcRenderer.invoke('workspace:notify',note),
      onClick:listen('workspace:notification-clicked'),
      setBadge:count => ipcRenderer.invoke('workspace:badge',count),
    },
    ...(process.argv.includes('--azaris-mac') && {mac:{
      get:mac('get'), onChange:listen('workspace:mac-changed'), turnOn:mac('turnOn'), update:mac('update'),
      addFolder:mac('addFolder'), removeFolder:mac('removeFolder'), revokeRule:mac('revokeRule'),
      setAutoSend:mac('setAutoSend'), activity:mac('activity'), openPermission:mac('openPermission'),
      reimportChrome:mac('reimportChrome'), addChromeExtension:mac('addChromeExtension'),
    }}),
  })
}
