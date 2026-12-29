import { useRef, useState, type ReactNode } from 'react'
import { Menu } from '@/app/_components/ui/menu'
import { cn } from '@/lib/utils'

/** A small card that opens over the message box, from a button in its row.
 * Pressing a button in it closes it. */
export function Popup({ label, title = label, trigger, children, className, width = 'w-60' }: {
  label: string; title?: string; trigger: ReactNode; children: ReactNode; className?: string; width?: string
}) {
  const [open, setOpen] = useState(false)
  const button = useRef<HTMLButtonElement>(null)
  return <>
    <button ref={button} type="button" aria-label={label} title={title} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(!open)}
      className={cn('ml-1.5 flex h-8 min-w-0 shrink-0 items-center gap-1.5 rounded-full px-2.5 text-[13px] tabular-nums text-muted-foreground transition-colors hover:bg-muted-foreground/10 hover:text-foreground', className)}>
      {trigger}</button>
    <Menu open={open} onOpenChange={setOpen} anchorRef={button} side="top" role="dialog" aria-label={label} className={cn('max-h-[60dvh] max-w-[calc(100vw-1rem)] overflow-y-auto', width)}>
      <div onClick={e => { if ((e.target as Element).closest('button')) setOpen(false) }}>{children}</div>
    </Menu>
  </>
}
