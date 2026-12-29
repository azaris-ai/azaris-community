import { Globe, Loader2, RefreshCw, Trash2, X } from 'lucide-react'
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/app/_components/ui/dialog'
import { cn } from '@/lib/utils'
import { get, post } from '../../api/client'
import { showBrowser } from '../../app/browserDock'
import { toast, toastError } from '../../ui'
import { LiveView } from './LiveView'

// The agent's browser, beside the page or over it on a phone.

const narrowest = 360, page = 480 // what the page beside it keeps
const widthKey = 'azaris.community.browser-width.v1'
const savedWidth = () => {
  try { const n = Number(localStorage.getItem(widthKey)); return n >= narrowest ? n : undefined } catch { return undefined }
}

export default function BrowserDock({ agent, name, phone }: { agent: string; name: string; phone?: boolean }) {
  const [off, setOff] = useState<string>() // why it can't open, '' when it can
  const [view, setView] = useState(0)
  const [erasing, setErasing] = useState<'ask' | 'busy'>()
  const close = () => showBrowser(agent, false)

  useEffect(() => {
    let current = true
    setOff(undefined)
    get<{ available: boolean; reason?: string }>('/api/browser', { agent })
      .then(s => current && setOff(s.available ? '' : s.reason || 'The browser isn’t available.'), e => current && setOff((e as Error).message))
    return () => { current = false }
  }, [agent, view])

  async function erase() {
    setErasing('busy')
    try {
      await post('/api/browser', { action: 'erase' }, { agent })
      toast({ title: 'Browser erased' })
      setView(n => n + 1)
    } catch (error) { toastError('The browser wasn’t erased', error) }
    setErasing(undefined)
  }

  const icon = 'flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground disabled:opacity-50'
  const body = <>
    <div className={cn('flex shrink-0 items-center gap-2 border-b border-border px-3', phone ? 'h-[calc(3rem+env(safe-area-inset-top))] pt-[env(safe-area-inset-top)]' : 'h-11')}>
      <Globe className="size-4 text-muted-foreground"/>
      <span className="truncate text-[13px] font-medium text-foreground">{name}’s browser</span>
      <div className="ml-auto flex items-center gap-0.5">
        {off === '' && <>
          <button type="button" className={icon} aria-label="Reload the view" title="Reload the view" onClick={() => setView(n => n + 1)}><RefreshCw className="size-3.5"/></button>
          <button type="button" className={icon} aria-label="Erase this browser" title="Erase this browser and its sign-ins" disabled={erasing === 'busy'} onClick={() => setErasing('ask')}>
            {erasing === 'busy' ? <Loader2 className="size-3.5 animate-spin"/> : <Trash2 className="size-3.5"/>}
          </button>
        </>}
        <button type="button" className={icon} aria-label="Close browser" title="Close" onClick={close}><X className="size-4"/></button>
      </div>
    </div>
    <div className={cn('flex min-h-0 flex-1 flex-col', phone ? 'pb-[env(safe-area-inset-bottom)]' : 'overflow-y-auto p-3')}>
      {erasing === 'busy' ? null : off === undefined ? <div className="flex justify-center p-10"><Loader2 className="size-5 animate-spin text-muted-foreground"/></div>
        : off ? <p className="p-6 text-center text-[13px] text-muted-foreground">{off}</p>
        : <LiveView key={agent + view} agent={agent} name={name} fill={phone}/>}
      {off === '' && !phone && <p className="px-1 pt-2.5 text-[12px] text-muted-foreground">You and {name} share this browser. Sites you sign in to here stay signed in for {name}.</p>}
    </div>
    <Dialog open={erasing === 'ask'} onOpenChange={open => { if (!open) setErasing(undefined) }}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>Erase {name}’s browser?</DialogTitle>
          <DialogDescription>It closes every tab and signs {name} out of every site. Files it downloaded stay.</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <button type="button" autoFocus onClick={() => setErasing(undefined)} className="inline-flex h-9 items-center rounded-lg border border-border bg-input/30 px-3 text-[13px] font-medium text-foreground transition-colors hover:bg-muted/40">Cancel</button>
          <button type="button" onClick={() => void erase()} className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-red-500/40 bg-red-500/10 px-3 text-[13px] font-medium text-red-400 transition-colors hover:bg-red-500/20"><Trash2 className="size-3.5"/>Erase browser</button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </>
  return phone ? <section aria-label="Browser" className="fixed inset-0 z-40 flex flex-col bg-background">{body}</section> : <Resizable>{body}</Resizable>
}

/** Drag its left edge for more room. A double click goes back to the usual. */
function Resizable({ children }: { children: React.ReactNode }) {
  const box = useRef<HTMLElement>(null)
  const [width, setWidth] = useState(savedWidth)
  const [dragging, setDragging] = useState<{ x: number; width: number }>()
  const keep = (next?: number) => {
    setWidth(next)
    try { if (next) localStorage.setItem(widthKey, String(Math.round(next))); else localStorage.removeItem(widthKey) } catch { /* This visit only. */ }
  }
  function drag(e: ReactPointerEvent) {
    if (!dragging) return
    const room = Math.max(narrowest, (box.current!.parentElement?.clientWidth ?? Infinity) - page)
    setWidth(Math.min(room, Math.max(narrowest, dragging.width + dragging.x - e.clientX)))
  }
  function drop() {
    if (!dragging) return
    setDragging(undefined)
    keep(box.current!.getBoundingClientRect().width)
  }
  return <aside ref={box} aria-label="Browser" style={{ width, minWidth: narrowest, maxWidth: `calc(100% - ${page}px)` }}
    className={cn('relative flex h-full w-[min(50%,40rem)] shrink-0 flex-col border-l border-border bg-card/30', dragging && 'select-none')}>
    <div role="separator" aria-orientation="vertical" aria-label="Resize the browser" title="Drag to resize. Double-click to reset."
      onPointerDown={e => { if (e.button) return; e.preventDefault(); e.currentTarget.setPointerCapture?.(e.pointerId); setDragging({ x: e.clientX, width: box.current!.getBoundingClientRect().width }) }}
      onPointerMove={drag} onPointerUp={drop} onPointerCancel={drop} onDoubleClick={() => keep()}
      className={cn('absolute inset-y-0 -left-1 z-10 w-2 cursor-col-resize transition-colors hover:bg-primary/30', dragging && 'bg-primary/50')}/>
    {children}
  </aside>
}
