import { lazy, Suspense, useState } from 'react'
import { FolderUp } from 'lucide-react'
import type { Agent } from '../../api/types'
import { Button, Dialog, DialogDescription, DialogFooter, DialogHeader, DialogTitle, SkeletonLines } from '../../ui'

const ImportAgent = lazy(() => import('../settings/ImportAgent').then(m => ({ default: m.ImportAgent })))

export function ImportHermes({ agent, onImported }: { agent: Pick<Agent, 'id' | 'name'>; onImported: () => void }) {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const close = () => { if (!busy) setOpen(false) }
  return <>
    <button type="button" className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border bg-input/30 px-2.5 text-[12px] font-medium text-muted-foreground transition-colors hover:text-foreground"
      onClick={() => setOpen(true)}><FolderUp size={14}/>Import .hermes</button>
    <Dialog open={open} onClose={close} label="Import a .hermes folder" className="fl-import-dialog">
      <DialogHeader>
        <DialogTitle>Import a .hermes folder</DialogTitle>
        <DialogDescription>Bring an agent’s identity, memory, instructions, and skills into {agent.name}’s profile as versioned changes you can revert.</DialogDescription>
      </DialogHeader>
      <Suspense fallback={<SkeletonLines label="Loading"/>}><ImportAgent agent={agent} onImported={onImported} onBusy={setBusy}/></Suspense>
      <DialogFooter><Button variant="outline" disabled={busy} onClick={close}>Done</Button></DialogFooter>
    </Dialog>
  </>
}
