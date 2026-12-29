import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { useAppContext } from '@/app/_hooks/app-context'
import { AgentAccessSection } from '@/app/app/integrations/agent-access'
import { CardHeader, Notice, Pill as Badge } from '@/app/app/integrations/card-parts'
import { IntegrationsScreen, ReconnectList, type AppTile } from '@/app/app/integrations/integrations-screen'
import type { IntegrationsContentProps } from '@/app/app/integrations/integrations-content'
import { cn } from '@/lib/utils'
import { useAgent } from '../../app/store'
import { AskFor } from '../../frame/AskFor'
import { tileIcon } from '../../IntegrationIcon'
import { useCardToOpen } from '../cardToOpen'
import { channelTiles } from '../channels/channelTiles'
import { accountName, allowed, useApps, type Access, type Account, type Act, type AppAgent, type AppsState, type Catalog } from './api'
import { ComposioCard, EachAccount, KeyCard, need, OAuthCard, setKitNames, SeveralCard, ToolkitCard } from './cards'
import { buildTiles, connectionOf, findTile, isConnected, narrowed, type Connection, type Tile } from './catalog'
import { composioApps } from './composioApps'
import { CustomCard } from './CustomCard'
import { EmailCard, mailProvider } from './EmailCard'
import { cardBody, Pill, text } from './parts'

const named = (id: string) => id.replace(/^app:/, '').replace(/[_-]+/g, ' ')

/** Every app the agents can use, and a card for each. */
export function AppsContent({ routeMode, initialQuery, onOtherKind, minimal, first, tileLines, tileColumns, onConnected }: IntegrationsContentProps) {
  const { state, catalog, error, act, load } = useApps()
  const agent = useAgent(), known = useAppContext().agents
  const { id, onBack } = useCardToOpen()
  const [query, setQuery] = useState(initialQuery ?? '')
  // A link can name an app this list doesn't have. Then it is a search.
  const [wanted, setWanted] = useState(id)
  const [asking, setAsking] = useState(false)
  const tiles = useMemo(() => { const list = buildTiles(catalog); setKitNames(list); return list }, [catalog])
  const card = findTile(tiles, wanted)
  if (wanted && catalog && !card) { setQuery(named(wanted)); setWanted(undefined) }

  const appTile = (tile: Tile): AppTile => {
    const connection = connectionOf(tile, state), connected = isConnected(connection)
    const some = connected && state ? narrowed(connection, state.agents) : undefined
    return {
      id: tile.id, name: tile.name, keywords: tile.words, category: tile.category, line: tile.line, extra: first ? !first.includes(tile.id) : tile.more, icon: tileIcon(tile.icon, !!state?.available), connected,
      access: some && { line: some.line, agents: known.filter(a => some.can.some(c => c.id === a.id)) },
      card: tile.id === card?.id && catalog && state && <Card key={tile.id} {...{ tile, catalog, state, act, load, onOpen: setWanted }} agent={state.agents.find(a => a.id === agent.id) ?? agent}/>,
    }
  }
  // Inkbox has a card, and its place is in Ways to talk.
  const shown = card && !tiles.includes(card) ? [...tiles, card] : tiles
  const done = (id: string) => { const tile = findTile(tiles, id); return !!tile && isConnected(connectionOf(tile, state)) }
  const some = tiles.some(t => t.id !== 'inkbox' && isConnected(connectionOf(t, state)))
  useEffect(() => { if (state) onConnected?.(some) }, [!state, some])
  const place = (t: AppTile) => (first!.indexOf(t.id) + 1) || first!.length + 1
  return <>
    <IntegrationsScreen kinds="integrations" routeMode={routeMode} minimal={minimal} lines={tileLines} columns={tileColumns} tiles={[...shown.map(appTile), ...channelTiles.map(tile => ({ ...tile, connected: false, card: null }))]}
      pick={(all, searching) => (first && !searching ? [...all].sort((a, b) => place(a) - place(b)) : [...all.filter(t => !t.extra || !searching), ...all.filter(t => t.extra && searching)]).filter(t => t.id !== 'inkbox')}
      query={query} onQueryChange={setQuery} openId={card && catalog && state ? card.id : null}
      onOpenIdChange={id => id ? setWanted(id) : onBack && !query ? onBack() : setWanted(undefined)}
      loading={!state && !error} onOtherKind={onOtherKind} onRequest={() => setAsking(true)}
      notices={<>
        {error && <Notice tone="bad" className="mb-4">{error}</Notice>}
        {state?.reason && <p className={cn(need, 'mb-4')}>{state.reason}</p>}
        {!!state?.relink?.length && !query && <ReconnectList items={state.relink.map(i => ({ ...i, done: done(i.id) }))} onOpen={setWanted} onDismiss={() => void act({ action: 'dismiss' }).catch(() => {})}/>}
      </>}/>
    {asking && <AskFor onClose={() => setAsking(false)}/>}
  </>
}

type CardArgs = { tile: Tile; catalog: Catalog; state: AppsState; act: Act; agent: AppAgent; load: () => Promise<void>; onOpen: (id: string) => void }

function Card({ tile, catalog, state, act, agent, load, onOpen }: CardArgs) {
  const connection = connectionOf(tile, state)
  const { accounts, toolkit, via, composio } = connection
  const spec = tile.app ? catalog.apps[tile.app] : undefined
  const { agents } = state, known = useAppContext().agents
  // An app with its own card, reached through Composio only, keeps that connection.
  const direct = !!spec && !(toolkit && !accounts.length)
  const [own, setOwn] = useState(direct)
  const base = { accounts, act, agents, agent }
  let body: ReactNode
  if (!state.available) body = <div className={cardBody}><p className={need}>{state.reason}</p></div>
  else if (spec && (own || direct)) {
    const Body = { key: spec.max > 1 ? SeveralCard : KeyCard, device: SeveralCard, oauth: OAuthCard, custom: CustomCard, composio: KeyCard, email: spec.max > 1 ? EmailCard : KeyCard }[spec.kind]
    const mailboxes = spec.id === 'apple_calendar' && !accounts.length ? state.accounts.filter(a => a.app === 'email' && a.values?.provider === 'icloud') : undefined
    const several = accounts.length > 1 && spec.max === 1
    const one = (account: Account) => { const only = { ...base, accounts: [account] }; return spec.kind === 'composio' ? <ComposioCard spec={spec} {...only} onOpen={onOpen}/> : <Body spec={spec} {...only}/> }
    body = several ? <EachAccount spec={spec} {...base}>{one}</EachAccount> : mailboxes?.length ? <KeyCard spec={spec} {...base} lend={mailboxes}/> : spec.kind === 'composio' ? <ComposioCard spec={spec} {...base} onOpen={onOpen}/> : <Body spec={spec} {...base}/>
  } else body = <><ToolkitCard tile={tile} toolkit={toolkit} via={via} composio={composio} spec={catalog.apps.composio_connect} act={act} agent={agent}/>
    {spec && <button type="button" className={cn(text.button, 'mt-4')} onClick={() => setOwn(true)}>Connect it with its own {spec.kind === 'key' ? 'key' : 'sign-in'} instead</button>}</>

  // Who may use each account, as the shared list takes it.
  const records = useMemo(() => {
    const row = (slug: string, name: string, access?: Access) => ({
      provider: 'account', slug, status: 'connected', configured: true, config: { account_label: name },
      access: { new_agents: access?.later ?? true, agent_ids: state.agents.filter(a => allowed(access, a.id)).map(a => a.id) },
    })
    const { accounts, via } = connectionOf(tile, state)
    return [
      ...accounts.map(a => row(a.id, spec ? accountName(a, spec) : '', a.access)),
      ...via.map(({ composio, toolkit }) => row(composio.id + '/' + toolkit.id, 'Through your Composio account' + (via.length > 1 ? ` (${accountName(composio, catalog.apps.composio_connect)})` : ''), toolkit.access)),
    ]
  }, [tile, state, spec, catalog])
  const pill = accounts.length || !toolkit ? spec?.kind === 'custom' && accounts.length > 1 ? <Badge tone="good">{accounts.length} connected</Badge> : spec?.id !== 'email' && <Pill accounts={accounts} spec={spec?.max === 1 ? spec : undefined}/>
    : <Pill accounts={[{ id: '', app: '', tools: 0, problem: composio?.problem, reconnect: composio?.reconnect }]}/>
  return <>
    <CardHeader logo={tileIcon(tile.icon, state.available)} name={spec?.name ?? tile.name} pill={pill}>{describe(tile, spec, connection)}</CardHeader>
    {body}
    <AgentAccessSection name={spec?.kind !== 'custom' ? spec?.name ?? tile.name : accounts.length === 1 ? accountName(accounts[0], spec) : 'your MCP servers'}
      actingAgentId={agent.id} agents={known} records={records} onSaved={() => void load()}/>
  </>
}

function describe(tile: Tile, spec: Catalog['apps'][string] | undefined, { accounts }: Connection) {
  const [first] = accounts
  if (spec?.id === 'email' && first) return accounts.length > 1 ? `${accounts.length} mailboxes connected` : `${accountName(first, spec)} via ${mailProvider(first.values?.provider)}`
  if (spec && spec.id !== 'custom_mcp' && accounts.length > 1) return `${accounts.length} ${spec.noun ?? 'account'}s connected`
  return spec?.about ?? (tile.toolkit && composioApps[tile.toolkit]?.about) ?? tile.about ?? ''
}
