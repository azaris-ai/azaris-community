import { useEffect, useState, type FormEvent } from 'react'
import { LoaderCircle } from 'lucide-react'
import { Button } from '@/app/_components/ui/button'
import { SettingsSection } from '@/app/app/settings/section'
import { captureZone, saveOwner, useOwner } from '../../app/owner'
import { toast, toastError } from '../../ui'

/** What every agent calls its owner. */
export function OwnerName() {
  const saved = useOwner()?.name
  const [name, setName] = useState(saved ?? '')
  const [busy, setBusy] = useState(false)
  useEffect(() => { if (saved === undefined) captureZone().catch(() => {}) }, [])
  useEffect(() => { if (saved !== undefined) setName(saved) }, [saved])
  async function save(e: FormEvent) {
    e.preventDefault()
    if (busy || saved === undefined || name.trim() === saved) return
    setBusy(true)
    try {
      const { name: now } = await saveOwner({ name: name.trim() })
      setName(now)
      toast({ title: now ? `Your agents call you ${now}` : 'Name removed' })
    } catch (error) { toastError('Couldn’t save', error) }
    setBusy(false)
  }
  return <SettingsSection title="Your name"><form className="space-y-4" onSubmit={e => void save(e)}>
    <label className="block space-y-1.5">
      <span className="text-[13px] text-muted-foreground">Your name</span>
      <input value={name} maxLength={40} autoComplete="given-name" disabled={saved === undefined} onChange={e => setName(e.target.value)}
        className="h-9 w-full rounded-lg border border-border bg-background px-3 text-sm text-foreground outline-none transition-colors focus:border-primary/60 pointer-coarse:text-[16px]"/>
      <span className="block text-[12px] text-muted-foreground/80">What your agents call you.</span>
    </label>
    <Button type="submit" disabled={busy || saved === undefined || name.trim() === saved}>{busy && <LoaderCircle className="size-3.5 animate-spin"/>}Save</Button>
  </form></SettingsSection>
}
