import { openOverlay } from '../../app/overlays'
import { getRoute, navigate, parse, speakPath, useRoute } from '../../app/router'
import { connectorLink } from '../../connectorLinks'

/** Go to an address inside the app. On a phone that shows the page itself. An
 * agent's bare address keeps the chat that is already open, and Speak opens on
 * the one that was. A window over the page that is open leaves it alone. */
export function go(href: string) {
  const url = new URL(href, location.origin), window = connectorLink(url.searchParams)
  if (window && url.pathname === pathOf(getRoute().page)) return openOverlay(window)
  const to = parse(url), here = getRoute()
  const open = to.page === 'chat' && !to.session && !to.starts && here.page === 'chat' && here.agent === to.agent
  const spoken = to.page === 'speak' && !to.session && here.page === 'chat' && here.agent
  navigate(open ? location.pathname + location.search : spoken ? speakPath(spoken, here.session) : href, { phone: 'workspace' })
}

const router = { push: (href: string, _options?: object) => go(href), prefetch(_href: string) {} }
export const useRouter = () => router

/** The app opens on Chat, whatever address it was given. */
const pathOf = (page: string) => page === 'chat' ? '/app/chat' : location.pathname
export const usePathname = () => pathOf(useRoute().page)
