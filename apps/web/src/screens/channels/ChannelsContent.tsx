import { lazy, Suspense, useCallback, useEffect, useRef, useState, type ComponentType, type ReactNode } from 'react'
import { Loader2 } from 'lucide-react'
import { CardHeader, Notice } from '@/app/app/integrations/card-parts'
import { ChannelCard } from '@/app/app/integrations/channel-card'
import type { IntegrationsContentProps } from '@/app/app/integrations/integrations-content'
import { IntegrationsScreen } from '@/app/app/integrations/integrations-screen'
import { tileLogo } from '@/lib/tile-logo'
import { useAgent } from '../../app/store'
import { AskFor } from '../../frame/AskFor'
import { channelRecord, telegramRecord } from '../../host/lib/channels-api'
import { useCardToOpen } from '../cardToOpen'
import { channelTile, type ChannelId, type ChannelTile } from './channelCatalog'
import { channelEntry, loadChannels, loadTelegram, pollEvery, words, type ChannelsStatus, type TelegramStatus } from './channelStatus'
import { channelTiles } from './channelTiles'
import { IMessageCard } from './IMessageCard'
import type { CardProps } from './parts'
import { WhatsAppCard } from './WhatsAppCard'

const TelegramCard = lazy(() => import('@/app/app/integrations/telegram-card').then(m => ({ default: m.TelegramCard })))
/** Cards of this app's own: here the line or the number is the owner's. */
const own: Partial<Record<ChannelId, ComponentType<CardProps>>> = { imessage: IMessageCard, whatsapp_cloud: WhatsAppCard }

/** What the server says about the agent's channels, asked again now and then. */
function useChannelStatus(agent: string) {
  const [status, setStatus] = useState<ChannelsStatus>()
  const [telegram, setTelegram] = useState<TelegramStatus>()
  const [error, setError] = useState('')
  const [asked, setAsked] = useState(0)
  const asking = useRef<AbortController>(undefined)
  const read = useCallback(async () => {
    asking.current?.abort()
    const { signal } = asking.current = new AbortController()
    const [channels, bot] = await Promise.allSettled([loadChannels(signal, agent), loadTelegram(signal, agent)])
    if (signal.aborted) return
    // What was known stays when one look fails.
    if (channels.status === 'fulfilled') { setStatus(channels.value); setError('') } else setError(words(channels.reason))
    if (bot.status === 'fulfilled') setTelegram(bot.value)
    setAsked(n => n + 1)
  }, [agent])
  const every = pollEvery(status) ?? 30_000
  useEffect(() => { void read(); return () => asking.current?.abort() }, [read])
  useEffect(() => {
    if (!asked) return
    const timer = setTimeout(read, every)
    return () => clearTimeout(timer)
  }, [asked, every, read])
  return { status, telegram, error, read, setStatus }
}

/** The apps the agent answers in, and whether each one works. */
export function ChannelsContent({ routeMode, initialQuery, onOtherKind, minimal, hideSearch, groups, tileLines, tileColumns, onTileHover, onConnected }: IntegrationsContentProps) {
  const agent = useAgent()
  const { status, telegram, error, read, setStatus } = useChannelStatus(agent.id)
  const [query, setQuery] = useState(initialQuery ?? '')
  const [open, setOpen] = useState(channelTile(useCardToOpen().id)?.id)
  const [asking, setAsking] = useState(false)
  const close = () => setOpen(undefined)

  const state = (id: ChannelId) => {
    if (id === 'telegram') return telegram?.connected ? telegram.warning ? 'error' : 'connected' : undefined
    const entry = channelEntry(status, id)
    return entry?.configured ? entry.state : undefined
  }
  const some = channelTiles.some(tile => state(tile.id) === 'connected')
  useEffect(() => { onConnected?.(some) }, [some])
  function card(tile: ChannelTile): ReactNode {
    const { id } = tile, known = id === 'telegram' ? telegram : status
    if (known?.enabled) {
      if (id === 'telegram') return <Suspense fallback={<Loading/>}><TelegramCard agentId={agent.id} agentName={agent.name} record={telegramRecord(telegram!)} onChanged={read} onPaired={read} onDone={close}/></Suspense>
      const Own = own[id]
      if (Own) return <Own tile={tile} name={agent.name} status={status!} onStatus={setStatus}/>
      return <ChannelCard agentId={agent.id} agentName={agent.name} provider={{ ...tile, id: id as 'slack' }} record={channelRecord(channelEntry(status, id))} onChanged={read} onConnected={close}/>
    }
    return <>
      {id !== 'telegram' && <CardHeader logo={tileLogo(id)} name={tile.name}>{tile.description}</CardHeader>}
      <div className={id === 'telegram' ? undefined : 'mt-5'}>{known ? <NeedsLive app={tile.name}/> : error ? <Notice tone="bad">{error}</Notice> : <Loading/>}</div>
    </>
  }
  return <>
    <IntegrationsScreen kinds="channels" {...{ routeMode, minimal, hideSearch, groups, onTileHover }} lines={tileLines} columns={tileColumns} query={query} onQueryChange={setQuery}
      tiles={channelTiles.map(tile => ({ ...tile, connected: state(tile.id) === 'connected', problem: state(tile.id) === 'error', card: tile.id === open && card(channelTile(open)!) }))}
      openId={open ?? null} onOpenIdChange={id => setOpen(channelTile(id ?? undefined)?.id)} onOtherKind={onOtherKind} onRequest={() => setAsking(true)}/>
    {asking && <AskFor onClose={() => setAsking(false)}/>}
  </>
}

const Loading = () => <p className="flex justify-center py-10 text-muted-foreground" role="status"><Loader2 className="size-5 animate-spin" aria-label="Loading"/></p>

/** Where a channel can't be connected: the demo, a model on this computer
 * alone, or somebody else's gateway. */
const NeedsLive = ({ app }: { app: string }) => <p className="text-[13px] leading-relaxed text-muted-foreground">
  {app} needs an agent that runs in Live. This workspace doesn’t, so there is nothing to connect here. Start one with <code className="rounded bg-muted/40 px-1 py-0.5 text-[11px]">make live</code> or the Azaris app.</p>
