import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { Info } from 'lucide-react'

/** A small “what is this?” mark. Its text shows on hover, focus or tap. */
export function InfoTip({ label, align = 'start', className = '', children }: {
  /** What the mark explains, e.g. “About memory”. */
  label: string
  align?: 'start' | 'center' | 'end'
  className?: string
  children: ReactNode
}) {
  const id = useId()
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    if (!open) return
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    const outside = (e: PointerEvent) => { if (!root.current?.contains(e.target as Node)) setOpen(false) }
    document.addEventListener('keydown', key)
    document.addEventListener('pointerdown', outside)
    return () => {
      document.removeEventListener('keydown', key)
      document.removeEventListener('pointerdown', outside)
    }
  }, [open])
  // A tap sends hover, then click. Both only ever open it, so it stays open.
  return <span ref={root} className={'ui-tip ' + className} onMouseEnter={() => setOpen(true)} onMouseLeave={() => setOpen(false)}>
    <button type="button" aria-label={label} aria-describedby={open ? id : undefined} aria-expanded={open}
      onClick={() => setOpen(true)} onFocus={() => setOpen(true)} onBlur={() => setOpen(false)}><Info size={14}/></button>
    {open && <span id={id} role="tooltip" className={'ui-tip-text ui-tip-' + align}>{children}</span>}
  </span>
}
