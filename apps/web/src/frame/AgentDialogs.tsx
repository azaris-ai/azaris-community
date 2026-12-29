import { useEffect, useState } from 'react'
import { LoaderCircle, Plus, Trash2 } from 'lucide-react'
import { AgentFace, agentTints } from '@azaris/ui/agent-face'
import { get } from '../api/client'
import type { Agent, Roster } from '../api/types'
import { openAgent } from '../app/openChat'
import { closeOverlay } from '../app/overlays'
import { isChatPage } from '../app/pages'
import { getRoute } from '../app/router'
import { createAgent, deleteAgent, getState, useAgents, useStore } from '../app/store'
import { Button, Dialog, DialogDescription, DialogFooter, DialogHeader, DialogTitle, toast } from '../ui'

/** A colour no other agent has yet, while there are any. */
export function freeColor(agents: Pick<Agent, 'color'>[], random = Math.random) {
  const free = agentTints.filter(t => !agents.some(a => a.color.toLowerCase() === t.color))
  const from = free.length ? free : agentTints
  return from[Math.floor(random() * from.length)].color
}

export const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()
const reason = (error: unknown, fallback: string) => error instanceof Error && error.message ? error.message : fallback

/** The New agent window. */
export function NewAgent() {
  const agents = useAgents()
  const replay = useStore(s => s.mode === 'replay')
  const [name, setName] = useState('')
  const [color, setColor] = useState(() => freeColor(agents))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [crowded, setCrowded] = useState(false)
  useEffect(() => { get<Roster>('/api/agents').then(roster => setCrowded(!!roster.crowded), () => {}) }, [])
  const wanted = name.trim()
  const taken = !!wanted && agents.some(a => sameName(a.name, wanted))
  const close = () => { if (!saving) closeOverlay() }

  async function save(e: React.FormEvent) {
    e.preventDefault()
    if (!wanted || taken || saving) return
    setSaving(true)
    setError('')
    try {
      const made = await createAgent(wanted, color)
      toast({ title: made.name + ' created', text: replay ? undefined : 'Setting it up now. It’ll say hi here in a moment.' })
      openAgent(made.id)
      closeOverlay()
    } catch (error) {
      setError(reason(error, 'Something went wrong. Please try again.'))
      setSaving(false)
    }
  }

  const hint = taken ? `You already have an agent called ${wanted}.`
    : replay ? 'This is a demo. New agents and changes go away when it stops.'
    : 'It’ll ask what you want it to do, then set itself up from your answer.'
  return <Dialog onClose={close} label="New agent">
    <DialogHeader><DialogTitle>New agent</DialogTitle></DialogHeader>
    <form className="fr-create" onSubmit={save}>
      <div className="fr-create-name">
        <AgentFace color={color} size={56}/>
        <div>
          <input autoFocus value={name} maxLength={60} placeholder="Name your agent" aria-label="Agent name" aria-invalid={taken || undefined}
            onChange={e => { setName(e.target.value); setError('') }}/>
          <p data-error={taken || undefined} role={taken ? 'alert' : undefined}>{hint}</p>
        </div>
      </div>
      <Colors value={color} onChange={setColor}/>
      {crowded && <p className="fr-create-note">Docker is almost out of memory, and each running agent takes about 400 MB. Stop one you don’t need, or give Docker more memory.</p>}
      {error && <p className="fr-create-error" role="alert">{error}</p>}
      <DialogFooter>
        <Button variant="ghost" size="sm" disabled={saving} onClick={close}>Cancel</Button>
        <Button type="submit" size="sm" disabled={saving || !wanted || taken}>
          {saving ? <LoaderCircle size={14} className="fr-spin"/> : <Plus size={14}/>}
          <span className="fr-cut">{wanted ? 'Create ' + wanted : 'Create agent'}</span>
        </Button>
      </DialogFooter>
    </form>
  </Dialog>
}

/** Faces to pick from. The arrow keys move through them like any radio group. */
function Colors({ value, onChange }: { value: string; onChange: (color: string) => void }) {
  return <div role="radiogroup" aria-label="Color" className="fr-colors">
    {agentTints.map(tint => <label key={tint.name} title={tint.name}>
      <input type="radio" name="color" aria-label={tint.name} value={tint.color} checked={value === tint.color} onChange={() => onChange(tint.color)}/>
      <AgentFace color={tint.color} size={28}/>
    </label>)}
  </div>
}

export function DeleteAgent({ id }: { id: string }) {
  const agents = useAgents()
  const [agent] = useState(() => agents.find(a => a.id === id))
  const [typed, setTyped] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  if (!agent) return null
  const matches = sameName(typed, agent.name)
  const close = () => { if (!busy) closeOverlay() }

  async function remove(e: React.FormEvent) {
    e.preventDefault()
    if (busy || !matches) return
    setBusy(true)
    setError('')
    const { page, agent: shown } = getRoute()
    const open = getState().active === id
    try {
      await deleteAgent(id)
      closeOverlay()
      // Its chat went with it. The next agent takes its place.
      if (open && isChatPage(page) && shown === id) openAgent(getState().active)
    } catch (error) {
      setError(reason(error, 'Deletion failed. Please try again.'))
      setBusy(false)
    }
  }

  return <Dialog onClose={close} label="Delete agent">
    <DialogHeader>
      <DialogTitle>Delete {agent.name}?</DialogTitle>
      <DialogDescription>Permanently removes this agent — its identity, memory, and chats. Your connected apps stay. This cannot be undone.</DialogDescription>
    </DialogHeader>
    <form className="fr-delete" onSubmit={remove}>
      <label>Type <code>{agent.name}</code> to confirm.
        <input autoFocus autoComplete="off" value={typed} disabled={busy} onChange={e => setTyped(e.target.value)}/></label>
      {error && <p role="alert">{error}</p>}
      <DialogFooter>
        <button type="button" className="fr-dialog-button" disabled={busy} onClick={close}>Cancel</button>
        <button type="submit" className="fr-dialog-button fr-dialog-warn" disabled={busy || !matches}>
          {busy ? <LoaderCircle size={14} className="fr-spin"/> : <Trash2 size={14}/>}Delete agent
        </button>
      </DialogFooter>
    </form>
  </Dialog>
}
