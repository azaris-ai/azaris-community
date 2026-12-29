import type { ChannelChange, ChannelEntry, ChannelsStatus, TelegramAction, TelegramStatus } from '../screens/channels/channelStatus'

// /api/channels and /api/telegram of the mock server. Nothing here is a
// provider: any token that looks right connects.

type Post = Omit<ChannelChange, 'channel'> & { action: string; channel: string }

const names = ['imessage', 'whatsapp_cloud', 'discord', 'slack', 'buzz']
const facts: Record<string, Record<string, string>> = {
  slack: { team: 'Garden Club', bot: 'atlas', app: 'A0EXAMPLE', ownerName: 'sam' },
  discord: { app: '123456789012345678', bot: 'atlas', content: 'on', codeGrant: 'off', ownerName: 'sam', invite: 'https://discord.com/oauth2/authorize?client_id=123456789012345678', botPage: 'https://discord.com/developers/applications' },
  whatsapp_cloud: { phone: '+1 555-010-0100', name: 'Garden Club', quality: 'GREEN' },
}
const found: Record<string, unknown> = {
  slack: { team: 'Garden Club', botName: 'atlas', appId: 'A0EXAMPLE', ownerId: 'U0EXAMPLE', ownerName: 'sam', channels: [{ id: 'C1', name: 'general' }, { id: 'C2', name: 'planning', private: true }] },
  discord: { channels: [{ id: '223456789012345678', name: 'general', server: 'Garden Club' }, { id: '323456789012345678', name: 'planning', server: 'Garden Club' }] },
}

export function createChannelsMock(live: boolean) {
  let channels: ChannelEntry[] = names.map(channel => ({ channel, configured: false, state: 'disconnected' }))
  let telegram: TelegramStatus = { enabled: live, connected: false }
  const view = (): ChannelsStatus => ({ enabled: live, channels })
  const json = (body: unknown, status = 200) => Response.json(body, { status })

  function answerChannels(body?: Post) {
    if (!body) return json(view())
    const { action, channel, token, appToken, userToken, owner, address, ...rules } = body
    const old = channels.find(entry => entry.channel === channel)
    if (!live || !old) return json({ error: 'Connections work only in Live.' }, 409)
    if (action === 'check') return json({ ...view(), found: found[channel] ?? null })
    if (action === 'connect' && !token && !old.configured) return json({ error: 'Paste the token first.' }, 400)
    const next: ChannelEntry = action === 'disconnect' ? { channel, configured: false, state: 'disconnected' } : {
      channel, configured: true, state: channel === 'whatsapp_cloud' ? 'waiting' : 'connected', address: address || old.address, rules, facts: { ...facts[channel], ...(userToken || old.facts?.reader) && { reader: 'sam' } },
      owner: owner || (channel === 'discord' ? '423456789012345678' : ''),
      ...(channel === 'whatsapp_cloud' && { webhookPath: '/hooks/whatsapp/' + 'a'.repeat(32), verifyToken: 'azaris_example' }),
    }
    channels = channels.map(entry => entry === old ? next : entry)
    return json(view())
  }

  function answerTelegram(url: URL, body?: TelegramAction) {
    if (url.searchParams.has('health')) return json({ checked: true, username: telegram.username })
    if (!body) return json(telegram)
    if (!live) return json({ error: 'Connections work only in Live.' }, 409)
    if (body.action === 'configure') telegram = { enabled: true, connected: false, pairing: true, pairingID: 'pair', username: 'Atlas_example_bot', code: 'ABCD2345', link: 'https://t.me/Atlas_example_bot?start=ABCD2345' }
    if (body.action === 'rules') telegram = { ...telegram, ...body.people && { people: body.people }, ...body.free && { free: body.free }, ...body.addressed !== undefined && { addressed: body.addressed } }
    if (body.action === 'disconnect') telegram = { enabled: true, connected: false }
    return json(telegram)
  }

  return {
    answer: (url: URL, body?: unknown) => url.pathname === '/api/channels' ? answerChannels(body as Post) : url.pathname === '/api/telegram' ? answerTelegram(url, body as TelegramAction) : undefined,
    /** What the providers do by themselves: a tap on Start, a lost connection. */
    setTelegram: (next: Partial<TelegramStatus>) => { telegram = { ...telegram, ...next } },
    setChannel: (channel: string, next: Partial<ChannelEntry>) => { channels = channels.map(entry => entry.channel === channel ? { ...entry, ...next } : entry) },
  }
}
