import { subscribeRoute } from '../../app/router'

// The open section of a settings page, in the address (#storage).

export function onSectionHash(update: () => void) {
  window.addEventListener('hashchange', update)
  const stop = subscribeRoute(update)
  return () => {
    window.removeEventListener('hashchange', update)
    stop()
  }
}

/** The entry keeps its state: the router's note of the phone's screen. */
export const writeSectionHash = (id: string) => window.history.replaceState(window.history.state, '', '#' + id)
