import { lazy, Suspense, useState } from 'react'
import { CloudUpload } from 'lucide-react'
import type { Agent } from '../../api/types'
import { Button, Dialog, DialogDescription, DialogFooter, DialogHeader, DialogTitle, SkeletonLines } from '../../ui'
import { cloudImportAvailable, openCloudImport } from '../settings/CloudAccess'

const AgentTransferPanel = lazy(() => import('../settings/AgentTransfer').then(m => ({ default: m.AgentTransferPanel })))

export function CopyToCloud({ agent }: { agent: Agent }) {
  const [open, setOpen] = useState(false)
  if (!cloudImportAvailable()) return null
  return <>
    <button type="button" className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border bg-input/30 px-2.5 text-[12px] font-medium text-muted-foreground transition-colors hover:text-foreground"
      onClick={() => setOpen(true)}><CloudUpload size={14}/>Copy to Cloud</button>
    <Dialog open={open} onClose={() => setOpen(false)} label="Copy to Azaris Cloud" className="fl-import-dialog">
      <DialogHeader>
        <DialogTitle>Copy to Azaris Cloud</DialogTitle>
        <DialogDescription>Review {agent.name} and take a copy to Azaris Cloud. This one stays here.</DialogDescription>
      </DialogHeader>
      <Suspense fallback={<SkeletonLines label="Loading"/>}><AgentTransferPanel agent={agent} onImport={openCloudImport}/></Suspense>
      <DialogFooter><Button variant="outline" onClick={() => setOpen(false)}>Done</Button></DialogFooter>
    </Dialog>
  </>
}
