// Production links target a card by its public tile ID. Opening a link only
// navigates to setup. It never submits a form or authorizes a provider.
const channels = new Set([
  'discord', 'slack', 'telegram', 'buzz', 'teams', 'imessage', 'whatsapp_channel', 'whatsapp_cloud',
])
export type ConnectorView =
  | { kind: 'talk'; id?: string }
  | { kind: 'plugins'; id?: string; query?: string; fromTalk?: boolean }

export function connectorLink(params: URLSearchParams): ConnectorView | undefined {
  const raw = params.get('open')?.trim() || ''
  const card = /^[a-z0-9_][a-z0-9_-]{0,63}$/.test(raw) ? raw : ''
  if (card && channels.has(card)) return {kind:'talk', id:card}
  if (card || params.get('plugins') === '1') {
    return {
      kind:'plugins',
      id: card || undefined,
      query: params.get('find')?.trim() || undefined,
    }
  }
  if (params.get('talk') === '1') return {kind:'talk'}
}
