import { useRef, type ReactNode } from 'react'
import { useModalBox } from './Dialog'

/** A panel that slides up from the bottom of a phone, or in from a side. */
export function Sheet({ open, ...rest }: { open: boolean; onClose: () => void; side?: 'bottom' | 'left' | 'right'; title?: ReactNode; label?: string; className?: string; children: ReactNode }) {
  return open ? <SheetBox {...rest}/> : null
}

function SheetBox({ onClose, side = 'bottom', title, label, className = '', children }: Omit<Parameters<typeof Sheet>[0], 'open'>) {
  const box = useRef<HTMLDivElement>(null)
  useModalBox(box, onClose)
  return <div className="ui-overlay ui-overlay-sheet">
    <div className="ui-backdrop" aria-hidden onClick={onClose}/>
    <div ref={box} role="dialog" aria-modal="true" tabIndex={-1} aria-label={label ?? (typeof title === 'string' ? title : undefined)}
      className={'ui-sheet ui-rise ui-sheet-' + side + (className && ' ' + className)}>
      {title && <h2 className="ui-sheet-title">{title}</h2>}
      {children}
    </div>
  </div>
}
