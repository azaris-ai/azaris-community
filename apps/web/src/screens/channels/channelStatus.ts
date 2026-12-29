import { get, post } from '../../api/client'
import type { LocalChannelId } from './channelCatalog'

// What the server says about this agent's channels. Tokens go in and never
// come back out.

export type ChannelState = 'disconnected' | 'starting' | 'connected' | 'waiting' | 'error'

/** Who it answers, and where. */
export type ChannelRules = {
  people?: string[]
  roles?: string[]
  places?: string[]
  open?: string[]
  anyone?: boolean
  everyMessage?: boolean
  inChannel?: boolean
  replyStyle?: '' | 'all' | 'off'
  home?: string
  homeName?: string
  homeThread?: string
  relay?: string
  mentions?: Partial<Record<Mention, boolean>>
  business?: string
}
export type Mention = 'everyone' | 'roles' | 'users' | 'replied'

export type ChannelEntry = {
  channel: string
  configured: boolean
  state: ChannelState
  error?: string
  owner?: string
  address?: string
  webhookPath?: string
  verifyToken?: string
  rules?: ChannelRules
  /** What the provider said about the bot. */
  facts?: Record<string, string>
}
export type ChannelsStatus = { enabled: boolean; channels: ChannelEntry[] }

export type SlackFound = {
  team: string; botName?: string; appId?: string; ownerId?: string; ownerName?: string
  channels?: { id: string; name: string; private?: boolean }[]
  channelsPublicOnly?: boolean
  channelsError?: 'missing_scope' | 'unavailable'
}
export type DiscordFound = { channels: { id: string; name: string; server: string }[]; pick?: string }

export type ChannelChange = { channel: LocalChannelId; owner?: string; token?: string; appToken?: string; userToken?: string; address?: string } & ChannelRules

export const loadChannels = (signal?: AbortSignal, agent?: string) => get<ChannelsStatus>('/api/channels', { signal, agent })
/** A blank token keeps the one that is saved. */
export const connectChannel = (change: ChannelChange, agent?: string) => post<ChannelsStatus>('/api/channels', { action: 'connect', ...change }, { agent })
export const disconnectChannel = (channel: LocalChannelId, agent?: string) => post<ChannelsStatus>('/api/channels', { action: 'disconnect', channel }, { agent })
export const checkChannel = <Found>(channel: LocalChannelId, token = '', owner = '', signal?: AbortSignal, agent?: string) =>
  post<ChannelsStatus & { found: Found }>('/api/channels', { action: 'check', channel, token, owner }, { signal, agent })

export const channelEntry = (status: ChannelsStatus | undefined, id: string) => status?.channels.find(entry => entry.channel === id)

/** Look again soon while something is connecting, and now and then otherwise. */
export const pollEvery = (status?: ChannelsStatus) =>
  !status?.enabled ? undefined : status.channels.some(entry => entry.state === 'starting') ? 2500 : 10_000

export type TelegramStatus = {
  enabled: boolean
  connected: boolean
  username?: string
  pairingID?: string
  pairing?: boolean
  code?: string
  link?: string
  owner?: number
  ownerName?: string
  warning?: string
  people?: number[]
  addressed?: boolean
  free?: number[]
}
export type TelegramHealth = { checked: boolean; tokenRevoked?: boolean; privacyMode?: boolean; elsewhere?: boolean; username?: string }
export type TelegramAction =
  | { action: 'configure'; token: string }
  | { action: 'rules'; pairingID: string; people?: number[]; addressed?: boolean; free?: number[] }
  | { action: 'disconnect'; pairingID: string }

export const loadTelegram = (signal?: AbortSignal, agent?: string) => get<TelegramStatus>('/api/telegram', { signal, agent })
export const loadTelegramHealth = (signal?: AbortSignal, agent?: string) => get<TelegramHealth>('/api/telegram?health=1', { signal, agent })
export const changeTelegram = (action: TelegramAction, agent?: string) => post<TelegramStatus>('/api/telegram', action, { agent })

/** What someone pastes as a list: commas, spaces, semicolons or lines. */
export const splitList = (raw: string) => [...new Set(raw.split(/[\s,;]+/).filter(Boolean))]
export const joinList = (list?: (string | number)[]) => (list ?? []).join(', ')
export const words = (error: unknown) => error instanceof Error && error.message ? error.message : 'Something went wrong. Try again.'
