// The main process behind window.azarisDesktop on the Cloud page. Each key of
// that object is one group of handlers, and a page only ever sees the groups
// that are registered. Mac access adds its own when the owner turns it on.
// Until then nothing here answers for them. The channel names are in
// mac/src/shared/ipc.ts, and a test compares them.
'use strict'

const prefixes = Object.freeze({
  updates:'web-update:', notifications:'web-notify:', offer:'web-offer:', place:'web-place:',
  mac:'web-mac:', hosting:'web-hosting:', hermes:'web-hermes:',
})
const channels = Object.freeze({
  groups:'web-bridge:groups',
  updateGet:'web-update:get', updateInstall:'web-update:install', updateChanged:'web-update:changed',
  updateChannel:'web-update:channel', updateNightly:'web-update:nightly', updateChannelChanged:'web-update:channel-changed',
  notifyShow:'web-notify:show', notifyBadge:'web-notify:badge', notifyClick:'web-notify:click',
  offerGet:'web-offer:get', offerAccept:'web-offer:accept',
  placeComputer:'web-place:computer',
})

/** trusts(event): it comes from Cloud's own page, in the top frame of the Cloud window. */
function createCloudBridge({ipcMain, trusts}) {
  const given = new Map()
  // Asked by the preload as each page loads.
  ipcMain.on(channels.groups,event => { event.returnValue = trusts(event) ? [...given.keys()] : null })
  return {
    handle(group, handlers) {
      if (!Object.hasOwn(prefixes,group) || given.has(group)) throw Error('Unknown bridge group')
      const names = Object.keys(handlers)
      if (names.some(name => !name.startsWith(prefixes[group]))) throw Error('A handler is outside its group')
      for (const name of names) {
        ipcMain.handle(name,async (event,...args) => trusts(event) ? handlers[name](...args) : null)
      }
      given.set(group,names)
    },
    withdraw(group) {
      for (const name of given.get(group) ?? []) ipcMain.removeHandler(name)
      given.delete(group)
    },
  }
}

module.exports = {createCloudBridge, channels}
