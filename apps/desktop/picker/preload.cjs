const {contextBridge, ipcRenderer} = require('electron')
contextBridge.exposeInMainWorld('workspaces', {
  check: mode => ipcRenderer.invoke('community:check',mode),
  open: mode => ipcRenderer.invoke('community:open',mode),
  cancel: mode => ipcRenderer.invoke('community:cancel',mode),
})

// A workspace suggestion only moves focus. The user must still activate
// the button in this trusted window before the existing open handler runs.
ipcRenderer.on('community:focus-mode', (_event, mode) => {
  for (const button of document.querySelectorAll('button[data-mode]')) {
    if (button.dataset.mode === mode) button.focus()
  }
})
