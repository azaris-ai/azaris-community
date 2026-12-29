import { useRef, useState, type ReactNode } from 'react'
import { Check, Copy, Loader2, Save, Trash2 } from 'lucide-react'
import { cardButton, CardHeader, Field, Notice, Pill } from '@/app/app/integrations/card-parts'
import { StatusPill } from '@/app/app/integrations/channel-card'
import { tileLogo } from '@/lib/tile-logo'
import type { ChannelTile, LocalChannelId } from './channelCatalog'
import { channelEntry, connectChannel, disconnectChannel, words, type ChannelChange, type ChannelsStatus } from './channelStatus'

// What the cards of this app's own channels share. The others are the shared
// ones.

export type CardProps = {
  tile: ChannelTile
  /** The agent's name. */
  name: string
  status: ChannelsStatus
  onStatus: (next: ChannelsStatus) => void
}

/** Saving and disconnecting one channel, and how that went. */
export function useChannel(channel: LocalChannelId, { status, onStatus }: Pick<CardProps, 'status' | 'onStatus'>) {
  const [busy, setBusy] = useState<'save' | 'check' | 'disconnect'>()
  const [error, setError] = useState('')
  const [saved, setSaved] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const entry = channelEntry(status, channel)

  async function run<T extends ChannelsStatus>(what: NonNullable<typeof busy>, work: () => Promise<T>) {
    if (busy) return
    setBusy(what)
    setError('')
    setSaved(false)
    try {
      const next = await work()
      onStatus(next)
      return next
    } catch (error) {
      setError(words(error))
    } finally {
      setBusy(undefined)
    }
  }
  return {
    entry, busy, error, setError, saved, run,
    configured: entry?.configured === true,
    async save(change: Omit<ChannelChange, 'channel'>) {
      const next = await run('save', () => connectChannel({ channel, ...change }))
      if (next) {
        setSaved(true)
        clearTimeout(timer.current)
        timer.current = setTimeout(() => setSaved(false), 2500)
      }
      return !!next
    },
    disconnect: () => run('disconnect', () => disconnectChannel(channel)),
  }
}
export type Channel = ReturnType<typeof useChannel>

export const note = 'text-[12px] leading-relaxed text-muted-foreground'
export const panel = 'grid gap-2 rounded-xl border border-border/60 bg-muted/20 px-4 py-3 text-[12px] leading-5 text-muted-foreground'

export const CardHead = ({ tile, channel, beta }: { tile: ChannelTile; channel: Channel; beta?: boolean }) =>
  <CardHeader logo={tileLogo(tile.id)} name={tile.name} pill={<>
    {beta && <Pill tone="quiet">Beta</Pill>}
    {channel.configured && <StatusPill configured status={channel.entry!.state === 'starting' ? 'connecting' : channel.entry!.state}/>}
  </>}>{tile.description}</CardHeader>

/** What went wrong or right with the last thing done here. */
export function Outcome({ channel, saved = 'Saved.' }: { channel: Channel; saved?: ReactNode }) {
  const { entry, configured, error } = channel
  return <>
    {channel.saved && <Notice tone="good">{saved}</Notice>}
    {error ? <Notice tone="bad">{error}</Notice> : configured && entry?.error && <Notice tone="bad">{entry.error}</Notice>}
  </>
}

export function CopyValue({ label, value }: { label: string; value: string }) {
  const [copied, setCopied] = useState(false)
  async function copy() {
    try { await navigator.clipboard.writeText(value) } catch { return /* It can be selected. */ }
    setCopied(true)
    setTimeout(() => setCopied(false), 1500)
  }
  return <Field label={label}><div className="flex items-center gap-2 rounded-lg border border-border bg-background px-3 py-2">
    <code className="min-w-0 flex-1 font-mono text-[12px] break-all text-foreground">{value}</code>
    <button type="button" className="shrink-0 text-muted-foreground transition-colors hover:text-foreground" aria-label={'Copy ' + label.toLowerCase()} onClick={() => void copy()}>{copied ? <Check className="size-3.5"/> : <Copy className="size-3.5"/>}</button>
  </div></Field>
}

export function Actions({ channel, onSave, label, children }: { channel: Channel; onSave: () => void; label?: string; children?: ReactNode }) {
  const { busy, configured } = channel
  return <div className="flex flex-wrap items-center gap-2 pt-1">
    <button type="button" className={cardButton.primary} disabled={!!busy} onClick={onSave}>
      {busy === 'save' ? <Loader2 className="size-3.5 animate-spin"/> : <Save className="size-3.5"/>}{label ?? (configured ? 'Save changes' : 'Connect')}
    </button>
    {children}
    {configured && <button type="button" className={cardButton.danger} disabled={!!busy} onClick={() => void channel.disconnect()}>
      {busy === 'disconnect' ? <Loader2 className="size-3.5 animate-spin"/> : <Trash2 className="size-3.5"/>}Disconnect
    </button>}
  </div>
}
