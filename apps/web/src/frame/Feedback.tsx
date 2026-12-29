import { useState } from 'react'
import { ExternalLink } from 'lucide-react'
import { issueDraft, prompts, type Kind } from './issueDraft'
import { Button, Dialog, DialogClose, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Segmented, TextArea, toast, toastError } from '../ui'

const kinds = (Object.keys(prompts) as Kind[]).map(value => ({ value, label: value }))
// GitHub turns away a longer address.
const longest = 7500

/** Writes a report and opens it as a draft on GitHub. Nothing is sent from here. */
export default function Feedback({ first = 'Feature', onClose }: { first?: Kind; onClose: () => void }) {
  const [kind, setKind] = useState<Kind>(first)
  const [text, setText] = useState('')
  const empty = !text.trim()
  const draft = issueDraft(kind, text), long = draft.length > longest
  async function copy() {
    try {
      await navigator.clipboard.writeText(text.trim())
      toast({ title: 'Copied' })
    } catch (error) { toastError('Couldn’t copy', error) }
  }
  return <Dialog onClose={onClose} label="Send feedback" className="fr-feedback">
    <DialogClose onClose={onClose}/>
    <DialogHeader><DialogTitle>Send feedback</DialogTitle><DialogDescription>Report a bug, request a feature, or ask for a new integration.</DialogDescription></DialogHeader>
    <Segmented label="Feedback type" value={kind} options={kinds} onChange={setKind}/>
    <TextArea aria-label="Feedback" rows={7} autoFocus placeholder={prompts[kind]} value={text} onChange={e => setText(e.target.value)}/>
    <DialogDescription role={long ? 'status' : undefined}>{long
      ? 'This is too long to open on GitHub. Copy it and paste it into a new issue there.'
      : 'Review on GitHub sends your text there, and everyone can read what you post. Leave out keys, personal information and security problems.'}</DialogDescription>
    <DialogFooter>
      <Button variant="outline" disabled={empty} onClick={() => void copy()}>Copy</Button>
      <Button disabled={empty || long} onClick={() => { window.open(draft, '_blank', 'noopener,noreferrer'); onClose() }}>Review on GitHub <ExternalLink size={14}/></Button>
    </DialogFooter>
  </Dialog>
}
