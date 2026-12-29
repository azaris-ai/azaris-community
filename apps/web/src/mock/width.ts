// jsdom has no matchMedia. The frame asks for one when it loads, so import
// this before anything of the app's.

let width: 'wide' | 'phone' = 'wide'
const listeners = new Set<() => void>()

if (typeof window !== 'undefined') window.matchMedia = query => ({
  get matches() { return width === 'phone' && query.includes('max-width: 767px') }, media: query,
  addEventListener: (_: string, update: () => void) => listeners.add(update),
  removeEventListener: (_: string, update: () => void) => listeners.delete(update),
}) as unknown as MediaQueryList

export function setWidth(next: typeof width) {
  width = next
  listeners.forEach(update => update())
}
