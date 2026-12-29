import { useEffect, useRef, type HTMLAttributes, type ReactNode, type RefObject } from 'react'
import { X } from 'lucide-react'

const focusable = 'a[href], button:not([disabled]), input:not([disabled]):not([type=hidden]), select:not([disabled]), textarea:not([disabled]), iframe, [tabindex]:not([tabindex="-1"])'

/** Dialogs can sit inside each other. The last one in the document is on top. */
const onTop = (box: Element | null) => {
  const all = document.querySelectorAll('[role=dialog][aria-modal=true]')
  return all[all.length - 1] === box
}

/** Escape closes the top dialog, Tab stays inside it, and focus returns to
 * where it was when it closes. */
export function useModalBox(box: RefObject<HTMLElement | null>, onClose: () => void) {
  const close = useRef(onClose)
  close.current = onClose
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null
    if (!box.current?.contains(before)) box.current?.focus({ preventScroll: true })
    function key(e: KeyboardEvent) {
      if (e.defaultPrevented || !onTop(box.current)) return
      if (e.key === 'Escape') {
        // Escape while composing text cancels the composition only.
        if (e.isComposing || e.keyCode === 229) return
        e.preventDefault()
        close.current()
      } else if (e.key === 'Tab') {
        const items = [...box.current!.querySelectorAll<HTMLElement>(focusable)].filter(el => el.getClientRects().length)
        const active = document.activeElement
        const outside = !box.current!.contains(active) || active === box.current
        const last = items.at(-1)
        if (!last || (e.shiftKey ? outside || active === items[0] : outside || active === last)) {
          e.preventDefault()
          ;(e.shiftKey ? last : items[0])?.focus()
        }
      }
    }
    document.addEventListener('keydown', key)
    return () => {
      document.removeEventListener('keydown', key)
      if (before?.isConnected && (!document.activeElement || document.activeElement === document.body)) before.focus({ preventScroll: true })
    }
  }, [])
}

export function Dialog({ open = true, onClose, className = '', label, still, children }: {
  open?: boolean
  onClose: () => void
  className?: string
  label?: string
  /** No entrance motion: its transform would trap a dialog opened inside. */
  still?: boolean
  children: ReactNode
}) {
  return open ? <DialogBox {...{ onClose, className, label, still, children }}/> : null
}

function DialogBox({ onClose, className, label, still, children }: { onClose: () => void; className: string; label?: string; still?: boolean; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null)
  useModalBox(box, onClose)
  return <div className="ui-overlay">
    <div className="ui-backdrop" aria-hidden onClick={onClose}/>
    <div ref={box} role="dialog" aria-modal="true" aria-label={label} tabIndex={-1}
      className={'ui-dialog' + (still ? '' : ' ui-rise') + (className && ' ' + className)}>{children}</div>
  </div>
}

type Box = HTMLAttributes<HTMLElement>
export const DialogHeader = ({ className = '', ...rest }: Box) => <div className={'ui-dialog-header ' + className} {...rest}/>
export const DialogTitle = ({ className = '', ...rest }: Box) => <h2 className={'ui-dialog-title ' + className} {...rest}/>
export const DialogDescription = ({ className = '', ...rest }: Box) => <p className={'ui-dialog-text ' + className} {...rest}/>
export const DialogFooter = ({ className = '', ...rest }: Box) => <div className={'ui-dialog-footer ' + className} {...rest}/>
export const DialogClose = ({ onClose, className = '' }: { onClose: () => void; className?: string }) =>
  <button type="button" aria-label="Close" className={'ui-dialog-close ' + className} onClick={onClose}><X size={16}/></button>
