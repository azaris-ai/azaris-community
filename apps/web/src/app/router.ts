import { useSyncExternalStore } from 'react'
import { isChatPage, pageInfo, pages, type PageId } from './pages'

/** The phone shows one screen at a time. Each history entry remembers which,
 * so the browser's Back climbs them one by one. */
export type PhoneScreen = 'home' | 'agent' | 'archived' | 'workspace'

export type Route = {
  page: PageId
  /** Set on a chat's address, in Chat or Speak. Other pages belong to the open agent. */
  agent?: string
  session?: string
  /** A link that starts a new chat, on its way to that chat's own address. */
  starts?: boolean
  query: URLSearchParams
  phone?: PhoneScreen
  /** The screen Back would show, when that is still inside the app. */
  under?: PhoneScreen
}

type Entry = { phone?: PhoneScreen; under?: PhoneScreen }

// An address typed by hand can hold a stray %.
function decode(part: string) {
  try { return decodeURIComponent(part) } catch { return part }
}

export function parse(url: URL, state: Entry | null = null): Route {
  const query = url.searchParams
  const path = url.pathname.replace(/\/+$/, '')
  const base = { query, phone: state?.phone, under: state?.under }
  const chat = /^\/app\/(chat|azaris)(?:\/([^/]+))?$/.exec(path)
  if (chat) return { ...base, page: chat[1] === 'chat' ? 'chat' : 'speak', agent: chat[2] && decode(chat[2]), session: query.get('session') || undefined }
  if (/^(\/app)?\/new$/.test(path)) return { ...base, page: 'chat', starts: true }
  // The longest match wins: /app/files/skills is Skills, not Files.
  const page = pages.filter(p => path === p.path || path.startsWith(p.path + '/')).sort((a, b) => b.path.length - a.path.length)[0]
  return { ...base, page: page?.id ?? 'chat' }
}

export const chatPath = (agent: string, session?: string, page: PageId = 'chat') =>
  `${pageInfo(page).path}/${encodeURIComponent(agent)}${session ? '?session=' + encodeURIComponent(session) : ''}`
export const speakPath = (agent: string, session?: string) => chatPath(agent, session, 'speak')

export const pagePath = (id: PageId, agent: string) => isChatPage(id) ? chatPath(agent, undefined, id) : pageInfo(id).path

const listeners = new Set<() => void>()
const inBrowser = typeof window !== 'undefined'
const read = () => inBrowser ? parse(new URL(window.location.href), window.history.state) : parse(new URL('http://localhost/'))
let route = read()

function changed() {
  route = read()
  listeners.forEach(update => update())
}

if (inBrowser) window.addEventListener('popstate', changed)

export const getRoute = () => route

export function subscribeRoute(update: () => void) {
  listeners.add(update)
  return () => { listeners.delete(update) }
}

export const useRoute = () => useSyncExternalStore(subscribeRoute, getRoute)

/** Go to an address. `phone` is the screen it shows on a phone, which stays
 * the same when it is left out. */
export function navigate(to: string, { replace, phone = route.phone }: { replace?: boolean; phone?: PhoneScreen } = {}) {
  const same = to === window.location.pathname + window.location.search
  if (same && phone === route.phone) return
  const entry: Entry = { phone, under: replace ? route.under : route.phone }
  window.history[replace ? 'replaceState' : 'pushState'](entry, '', to)
  changed()
}

/** The entry the app is on shows this screen now, without a step of its own. */
export function settleScreen(phone: PhoneScreen) {
  const { pathname, search, hash } = window.location
  if (phone !== route.phone) navigate(pathname + search + hash, { replace: true, phone })
}

/** The back arrow. It is the browser's Back when that shows the same screen,
 * so the two always agree. */
export function backTo(phone: PhoneScreen) {
  if (route.under === phone) window.history.back()
  else settleScreen(phone)
}

/** Drop one-time query options, such as ?plugins=1, once they are used. */
export function clearQuery(...keys: string[]) {
  const url = new URL(window.location.href)
  keys.forEach(key => url.searchParams.delete(key))
  window.history.replaceState(window.history.state, '', url)
  changed()
}

/** Props for a real link: a plain click stays in the app, and the browser
 * keeps its own new-tab and copy-link behaviour. */
export function link(to: string, onGo?: () => void, options?: Parameters<typeof navigate>[1]) {
  return {
    href: to,
    onClick(e: React.MouseEvent) {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
      e.preventDefault()
      navigate(to, options)
      onGo?.()
    },
  }
}
