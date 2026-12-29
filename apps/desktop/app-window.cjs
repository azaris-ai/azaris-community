// Every window and page this app opens and what it is. A role is given when it
// opens and never guessed: approval, pairing, overlay and permission-guide
// windows come and go on their own, and must not hold up an update.
'use strict'

const roles = Object.freeze(['workspace','cloud','approval','pairing','overlay','guide',
  'panel']) // Activity and settings for this Mac.

function createWindows({changed = () => {}} = {}) {
  const open = new Map()
  return {
    /** Track a window or page until it closes. Call as soon as it exists. */
    add(win, role, id) {
      if (!roles.includes(role) || open.has(win)) throw Error('Unknown window role')
      open.set(win,{role,id})
      win.once('closed',() => {
        open.delete(win)
        changed(role,'closed')
      })
      changed(role,'opened')
      return win
    },
    list:role => [...open].filter(([win,entry]) => entry.role === role && !win.isDestroyed()).map(([win]) => win),
    find:(role, id) => [...open].find(([win,entry]) => entry.role === role && entry.id === id && !win.isDestroyed())?.[0],
  }
}

module.exports = {createWindows}
