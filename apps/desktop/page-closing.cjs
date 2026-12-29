// Closing a page that may hold unsaved work, for a quit, an update restart or
// clearing the Cloud sign-in. A page is one in the app's window (one-window.cjs)
// or a window that Cloud opened itself.
'use strict'

const waits = {usual:30_000, forced:5000}
const closing = new Map() // page -> what it was asked, until it answers

/**
 * Resolves to true once the page is gone, false when it keeps its work and
 * undefined when it never answered. quiet asks the owner nothing. force ends a
 * page that doesn't answer, but still lets one that does keep its work. A page
 * that is closing already is asked once, for whoever wants more of it.
 */
function closePage(page, {quiet = false, force = false} = {}) {
  if (page.isDestroyed()) return Promise.resolve(true)
  const earlier = closing.get(page)
  if (earlier) {
    if (!quiet) earlier.quiet = false
    if (force) hurry(earlier)
    return earlier.answer
  }
  const now = {quiet, force}
  now.answer = new Promise(resolve => {
    let timer
    const done = result => {
      clearTimeout(timer)
      closing.delete(page)
      page.removeListener('closed',gone)
      resolve(result)
    }
    const gone = () => done(true)
    const late = () => {
      if (!now.force) return done(undefined)
      done(true)
      page.destroy()
    }
    now.wait = () => {
      clearTimeout(timer)
      timer = setTimeout(late,now.force ? waits.forced : waits.usual)
    }
    now.cancel = () => done(false)
    closing.set(page,now)
    page.once('closed',gone)
    now.wait()
    try { page.close() } catch { done(undefined) }
  })
  return now.answer
}

function hurry(now) {
  if (now.force) return
  now.force = true
  now.wait()
}

/** The owner quits while an update restart waits: every page that is asked now has less time. */
function hurryAll() {
  for (const now of closing.values()) {
    now.quiet = false
    hurry(now)
  }
}

/** The answer to will-prevent-unload. show brings the page forward, kept says it stays. */
function askToDiscard(event, page, {dialog, message, show, kept}) {
  const now = closing.get(page)
  if (now?.quiet) {
    kept()
    return now.cancel()
  }
  // It may be behind another page or window, or minimized, where nobody would
  // know what is asked. A window of its own also says whether it is in use.
  if (!page.isVisible() || page.isFocused?.() === false) show(page)
  const choice = dialog.showMessageBoxSync(page.window ?? page,{type:'warning', message,
    buttons:['Keep editing','Discard changes'], defaultId:0, cancelId:0})
  if (choice === 1) {
    event.preventDefault()
    now?.wait() // The time it took to answer doesn't count.
  } else {
    kept()
    now?.cancel()
  }
}

module.exports = {closePage, hurryAll, askToDiscard, waits}
