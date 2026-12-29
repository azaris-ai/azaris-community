// Agent notifications and the Dock badge for the Cloud page. The page decides
// what is worth one. It is remote, so everything it sends is checked and capped
// here. A click brings the window back and hands the page its own tag, so it
// opens that conversation in place.
'use strict'

const max = {title:120, body:300, tag:200, badge:9999}

function clip(text, length) {
  const line = text.replace(/\s+/g,' ').trim()
  return line.length > length ? line.slice(0,length-1)+'…' : line
}

/** The notification as it may be shown, or null when the page sent something else. */
function cleanNotification(raw) {
  if (!raw || typeof raw !== 'object') return null
  const {title, body, tag} = raw
  if (typeof title !== 'string' || typeof body !== 'string' || typeof tag !== 'string') return null
  const shown = clip(title,max.title)
  if (!shown || !tag || tag.length > max.tag) return null
  return {title:shown, body:clip(body,max.body), tag}
}

/** A whole number from 0 up. */
function cleanBadge(raw) {
  return typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? Math.min(Math.floor(raw),max.badge) : 0
}

/** opened(tag) runs on a click. A newer notification replaces one with the same tag. */
function createNotifier({app, Notification, opened}) {
  // Electron drops the click handler of a notification nobody holds on to.
  const shown = new Map()
  return {
    show(raw) {
      const wanted = cleanNotification(raw)
      if (!wanted || !Notification.isSupported()) return false
      shown.get(wanted.tag)?.close()
      const note = new Notification({title:wanted.title, body:wanted.body})
      shown.set(wanted.tag,note)
      const forget = () => { if (shown.get(wanted.tag) === note) shown.delete(wanted.tag) }
      note.on('click',() => {
        forget()
        opened(wanted.tag)
      })
      note.on('close',forget)
      note.show()
      return true
    },
    setBadge:raw => { app.setBadgeCount(cleanBadge(raw)) },
  }
}

module.exports = {createNotifier, cleanNotification, cleanBadge}
