import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ButtonHTMLAttributes, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode, type RefObject } from 'react'

// An anchored menu. It is fixed to the window and measured against its
// anchor, so a row inside a scrolling list can open one without clipping.
type Side = 'top' | 'bottom' | 'right'
type Align = 'start' | 'end'
export type Point = { x: number; y: number }
type Size = { width: number; height: number }

const edge = 8

function clamp(point: Point, size: Size): Point {
  const fit = (value: number, room: number) => Math.min(Math.max(value, edge), Math.max(room - edge, edge))
  return { x: fit(point.x, window.innerWidth - size.width), y: fit(point.y, window.innerHeight - size.height) }
}

export function place(anchor: DOMRect, size: Size, side: Side, align: Align): Point {
  if (side === 'right') return clamp({ x: anchor.right + 8, y: align === 'end' ? anchor.bottom - size.height : anchor.top }, size)
  return clamp({
    x: align === 'end' ? anchor.right - size.width : anchor.left,
    y: side === 'top' ? anchor.top - size.height - 6 : anchor.bottom + 6,
  }, size)
}

// Escape and the arrow keys only reach the menu on top.
const surfaces: object[] = []

type SurfaceProps = {
  at?: Point
  anchor?: HTMLElement | null
  side?: Side
  align?: Align
  onClose: () => void
  className?: string
  children: ReactNode
  role?: 'menu' | 'listbox' | 'dialog'
  id?: string
  label?: string
  /** As wide as its anchor, like the list under a select. */
  matchWidth?: boolean
}

export function MenuSurface({ at, anchor, side = 'bottom', align = 'start', onClose, className = '', children, role = 'menu', id, label, matchWidth }: SurfaceProps) {
  const ref = useRef<HTMLDivElement>(null)
  const [point, setPoint] = useState<Point>()
  useLayoutEffect(() => {
    const el = ref.current!
    const size = { width: el.offsetWidth, height: el.offsetHeight }
    setPoint(at ? clamp(at, size) : anchor ? place(anchor.getBoundingClientRect(), size, side, align) : undefined)
  }, [at?.x, at?.y, anchor, side, align])

  const latest = useRef({ onClose, anchor })
  latest.current = { onClose, anchor }
  useEffect(() => {
    const token = {}
    const before = document.activeElement as HTMLElement | null
    surfaces.push(token)
    const close = () => latest.current.onClose()
    function outside(e: MouseEvent) {
      const target = e.target as Node
      // The trigger closes its own menu. Closing here too would let the
      // click that follows open it again.
      if (!ref.current?.contains(target) && !latest.current.anchor?.contains(target)) close()
    }
    function key(e: KeyboardEvent) {
      if (surfaces.at(-1) !== token) return
      if (e.key === 'Escape') {
        e.preventDefault()
        close()
        ;(latest.current.anchor ?? before)?.focus?.({ preventScroll: true })
        return
      }
      if (role === 'dialog') return
      const items = [...ref.current!.querySelectorAll<HTMLElement>('[role^=menuitem]:not(:disabled), [role=option]:not(:disabled)')]
      const now = items.indexOf(document.activeElement as HTMLElement)
      const next = e.key === 'ArrowDown' ? now + 1 : e.key === 'ArrowUp' ? (now < 0 ? items.length - 1 : now - 1)
        : e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 : undefined
      if (next === undefined || !items.length || (document.activeElement as HTMLElement)?.matches('input, textarea')) return
      e.preventDefault()
      items[(next + items.length) % items.length].focus()
    }
    // Only a scroll that moves the anchor closes the menu. A chat that
    // scrolls as its reply comes in must not.
    function scrolled(e: Event) {
      const box = e.target as Node
      if (ref.current?.contains(box)) return
      if (latest.current.anchor && !(box instanceof Document) && !box.contains(latest.current.anchor)) return
      close()
    }
    document.addEventListener('mousedown', outside)
    document.addEventListener('keydown', key)
    window.addEventListener('scroll', scrolled, true)
    window.addEventListener('resize', close)
    return () => {
      surfaces.splice(surfaces.indexOf(token), 1)
      document.removeEventListener('mousedown', outside)
      document.removeEventListener('keydown', key)
      window.removeEventListener('scroll', scrolled, true)
      window.removeEventListener('resize', close)
    }
  }, [])

  return <div ref={ref} role={role} id={id} aria-label={label} className={'ui-menu ' + className}
    // Unseen, not hidden: a hidden field can't take focus as the box opens.
    style={{ left: point?.x ?? 0, top: point?.y ?? 0, opacity: point ? undefined : 0,
      width: matchWidth && anchor ? anchor.offsetWidth : undefined }}>{children}</div>
}

type MenuProps = Omit<SurfaceProps, 'at' | 'anchor' | 'onClose'> & {
  open: boolean
  onOpenChange: (open: boolean) => void
  anchorRef: RefObject<HTMLElement | null>
}

export function Menu({ open, onOpenChange, anchorRef, ...rest }: MenuProps) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null)
  useLayoutEffect(() => { setAnchor(open ? anchorRef.current : null) }, [open, anchorRef])
  return open && anchor ? <MenuSurface {...rest} anchor={anchor} onClose={() => onOpenChange(false)}/> : null
}

export function MenuItem({ icon, end, destructive, onSelect, className = '', children, ...rest }: Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'onSelect'> & {
  icon?: ReactNode; end?: ReactNode; destructive?: boolean; onSelect?: () => void
}) {
  return <button type="button" role="menuitem" onClick={onSelect} {...rest}
    className={'ui-menu-item' + (destructive ? ' ui-danger' : '') + (className && ' ' + className)}>
    {icon && <span className="ui-menu-icon">{icon}</span>}
    <span className="ui-menu-text">{children}</span>
    {end}
  </button>
}

export const MenuSeparator = () => <div className="ui-menu-line" role="separator"/>

/** Right-click: spread `props` on the row, draw a MenuSurface at `position` while `open`. */
export function useContextMenu() {
  const [position, setPosition] = useState<Point>()
  const onContextMenu = useCallback((e: ReactMouseEvent) => {
    e.preventDefault()
    e.stopPropagation()
    // A menu opened from the keyboard has no pointer to open at.
    const box = e.currentTarget.getBoundingClientRect()
    setPosition(e.clientX || e.clientY ? { x: e.clientX, y: e.clientY } : { x: box.left, y: box.bottom + 6 })
  }, [])
  const close = useCallback(() => setPosition(undefined), [])
  return { props: { onContextMenu }, open: !!position, position: position ?? { x: 0, y: 0 }, show: setPosition, close }
}

/** Press and hold, for touch screens that send no contextmenu event. Check
 * `held` in the click handler: the tap that ends a hold must not also act. */
export function useLongPress(onHold: (x: number, y: number) => void) {
  const timer = useRef<number | undefined>(undefined)
  const origin = useRef<Point | undefined>(undefined)
  const held = useRef(false)
  const cancel = () => { window.clearTimeout(timer.current); origin.current = undefined }
  useEffect(() => cancel, [])
  return {
    held,
    handlers: {
      onPointerDown(e: ReactPointerEvent) {
        if (e.pointerType === 'mouse') return
        held.current = false
        cancel()
        const { clientX: x, clientY: y } = e
        origin.current = { x, y }
        timer.current = window.setTimeout(() => { held.current = true; onHold(x, y) }, 450)
      },
      onPointerMove(e: ReactPointerEvent) {
        const from = origin.current
        if (from && Math.hypot(e.clientX - from.x, e.clientY - from.y) > 8) cancel()
      },
      onPointerUp: cancel,
      onPointerCancel: cancel,
    },
  }
}
