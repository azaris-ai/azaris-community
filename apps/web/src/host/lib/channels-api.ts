import type { ChannelRecord } from '@/app/app/integrations/channel-card'
import type { TelegramPairingView } from '@/app/app/integrations/telegram-connect'
import type { AccessChange } from '@/lib/integration-access'
import type { SlackBotInfo } from '@/lib/slack-app'
import { ApiError, get, post } from '../../api/client'
import { getState } from '../../app/store'
import {
  changeTelegram, channelEntry, checkChannel, connectChannel, disconnectChannel, loadChannels, loadTelegram, loadTelegramHealth, splitList,
  type ChannelEntry, type ChannelRules, type DiscordFound, type Mention, type SlackFound, type TelegramStatus,
} from '../../screens/channels/channelStatus'
import type { LocalChannelId } from '../../screens/channels/channelCatalog'
import { allowed, isOpen, type AppsState } from '../../screens/integrations/api'

// The shared channel cards ask the hosted product's addresses and read its
// words. Here is what they mean to this app's own server.

const mentions = { everyone: 'everyone', roles: 'roles', users: 'users', replied: 'replied_user' } as const
const list = (items?: (string | number)[]) => (items ?? []).join(', ')
const yes = (on?: boolean) => on === undefined ? '' : String(on)

export function channelRecord(entry?: ChannelEntry): ChannelRecord | undefined {
  if (!entry) return
  const { rules = {}, facts = {} } = entry
  return {
    provider: entry.channel, slug: entry.channel, configured: entry.configured, problem: entry.error,
    status: entry.state === 'starting' ? 'connecting' : entry.state,
    config: {
      owner_user_id: entry.owner, allowed_users: list(rules.people), allowed_roles: list(rules.roles), allowed_channels: list(rules.places),
      home_channel: rules.home, home_channel_name: rules.homeName, home_channel_thread_id: rules.homeThread,
      require_mention: yes(!rules.everyMessage), auto_thread: yes(!rules.inChannel), reply_to_mode: rules.replyStyle || 'first',
      ...Object.fromEntries(Object.entries(mentions).map(([ours, theirs]) => ['allow_mention_' + theirs, yes(rules.mentions?.[ours as Mention])])),
      relay_replies: rules.relay === 'updates' ? 'azaris' : rules.relay, open_channels: (rules.open ?? []).join(','), user_token_saved: facts.reader && 'true',
      relay_url: entry.address, allow_all_users: yes(!!rules.anyone),
      discord_app_id: facts.app, discord_bot_name: facts.bot, discord_owner_name: facts.ownerName, invite_url: facts.invite, discord_intents_url: facts.botPage,
      discord_message_content: facts.content, discord_code_grant: yes(facts.codeGrant === 'on'),
    },
  }
}

export const telegramRecord = (status: TelegramStatus): ChannelRecord => ({
  provider: 'telegram', slug: 'telegram', configured: status.connected, status: status.connected ? 'connected' : 'pending', problem: status.warning,
  config: { require_mention: yes(!!status.addressed), free_response_chats: list(status.free), allowed_users: list(status.people) },
})

type Saved = Record<string, string | boolean | undefined>

/** Every save says all of a channel's rules. A token left out keeps the one
 * that is stored. */
async function save(agent: string, channel: LocalChannelId, body: Saved) {
  const said = (key: string) => String(body[key] ?? '').trim(), ids = (key: string) => splitList(said(key))
  const now = channelEntry(await loadChannels(undefined, agent), channel)
  const allow: ChannelRules['mentions'] = {}
  for (const [ours, theirs] of Object.entries(mentions)) if (typeof body['allow_mention_' + theirs] === 'boolean') allow[ours as Mention] = body['allow_mention_' + theirs] as boolean
  const relay = said('relay_replies')
  await connectChannel({
    channel, token: said('bot_token') || said('private_key'), owner: said('owner_user_id') || now?.owner || '',
    people: ids('allowed_users'), home: said('home_channel'), homeName: said('home_channel_name'),
    ...(channel === 'slack' && { appToken: said('app_token'), userToken: said('user_token'), open: ids('open_channels'), relay: relay === 'azaris' ? 'updates' : relay }),
    ...(channel === 'buzz' && { address: said('relay_url'), places: ids('allowed_channels'), anyone: body.allow_all_users === true }),
    ...(channel === 'discord' && {
      roles: ids('allowed_roles'), places: ids('allowed_channels'), homeThread: said('home_channel_thread_id'), mentions: allow,
      everyMessage: body.require_mention === false, inChannel: body.auto_thread === false, replyStyle: said('reply_to_mode') === 'first' ? '' as const : said('reply_to_mode') as 'all' | 'off',
    }),
  }, agent)
}

const slackInfo = (found: SlackFound): SlackBotInfo => ({
  team: found.team, team_id: '', bot_user_id: '', bot_name: found.botName, app_id: found.appId, owner_user_id: found.ownerId, owner_name: found.ownerName,
  channels: found.channels, channels_public_only: found.channelsPublicOnly, channels_error: found.channelsError,
})
const discordChannels = ({ channels }: DiscordFound) =>
  // Without a choice a routine writes to the owner's DM, so none is picked.
  ({ selected: '', channels: channels.map(c => ({ id: c.id, name: c.name, guild_id: c.server, guild_name: c.server })) })

async function telegramRules(agent: string, body: Saved) {
  const { pairingID, owner } = await loadTelegram(undefined, agent)
  const ids = (key: string) => splitList(String(body[key])).map(id => {
    if (Number.isSafeInteger(Number(id))) return Number(id)
    throw new ApiError(`"${id}" isn’t a Telegram ID. It is too long.`, 400)
  })
  await changeTelegram({
    action: 'rules', pairingID: pairingID!,
    ...('require_mention' in body && { addressed: !!body.require_mention }), ...('free_response_chats' in body && { free: ids('free_response_chats') }),
    ...('allowed_users' in body && { people: ids('allowed_users').filter(id => id !== owner) }),
  }, agent)
}

/** Telegram takes letters, digits and underscores, and wants "bot" at the end. */
export function botName(name: string) {
  const stem = name.replace(/[^A-Za-z0-9]/g, '').slice(0, 19) || 'Azaris'
  return stem + '_' + crypto.randomUUID().slice(0, 7) + '_bot'
}

const pairing = (agent: string, status: TelegramStatus): TelegramPairingView => ({
  status: status.connected ? 'paired' : status.pairing ? 'token_saved' : 'pending',
  suggested_username: botName(getState().agents.find(a => a.id === agent)?.name ?? ''),
  bot_username: status.username, start_code: status.code, deep_link: status.link,
  telegram_user: status.owner ? { id: status.owner, username: status.ownerName } : undefined,
})

/** /api/agents/{agent}/telegram/… */
export async function telegram(agent: string, what: string, rest: string | undefined, method: string, body: Saved) {
  if (what === 'pairing') return pairing(agent, method === 'PUT' && rest === 'token' ? await changeTelegram({ action: 'configure', token: String(body.bot_token) }, agent) : await loadTelegram(undefined, agent))
  if (what !== 'health') return
  const health = await loadTelegramHealth(undefined, agent), bot = health.username ? '@' + health.username : 'your bot'
  const name = getState().agents.find(a => a.id === agent)?.name ?? 'your agent'
  return {
    checked: health.checked, token_revoked: health.tokenRevoked, privacy_mode: health.privacyMode, bot_username: health.username,
    note: health.elsewhere ? `Another program is getting ${bot}’s messages, so ${name} misses them. Stop it, or connect ${name} with a bot of its own.` : undefined,
  }
}

/** Who may use an account, or an app inside a Composio account. */
async function access(agent: string, slug: string, change: AccessChange) {
  const [account, toolkit] = slug.split('/')
  const read = (state: AppsState) => { const found = state.accounts.find(a => a.id === account); return toolkit ? found?.toolkits?.find(t => t.id === toolkit)?.access : found?.access }
  const before = await get<AppsState>('/api/apps', { agent }), now = read(before)
  // Turning later agents on or off leaves today's agents as they are.
  const today = change.new_agents === undefined ? now?.agents : Object.fromEntries(before.agents.map(a => [a.id, allowed(now, a.id)]))
  const next = { later: change.new_agents ?? now?.later ?? true, agents: { ...today, ...change.agents } }
  const { state } = await post<{ state: AppsState }>('/api/apps', { action: 'access', account, ...(toolkit && { toolkit }), access: isOpen(next, before.agents) ? null : next }, { agent })
  const saved = read(state)
  return { access: { new_agents: saved?.later ?? true, agent_ids: state.agents.filter(a => allowed(saved, a.id)).map(a => a.id) } }
}

/** /api/agents/{agent}/integrations/… */
export async function integrations(agent: string, what: string, rest: string | undefined, method: string, body: Saved) {
  if (rest === 'access') return access(agent, what, body as AccessChange)
  if (what === 'telegram') {
    if (method === 'DELETE') return changeTelegram({ action: 'disconnect', pairingID: (await loadTelegram(undefined, agent)).pairingID! }, agent)
    return telegramRules(agent, body)
  }
  const channel = what as LocalChannelId
  if (method === 'DELETE') return disconnectChannel(channel, agent)
  if (rest === 'runtime') return save(agent, channel, body)
  if (channel === 'slack' && rest === 'check') return slackInfo((await checkChannel<SlackFound>(channel, String(body.bot_token), String(body.owner_user_id), undefined, agent)).found)
  if (channel === 'discord' && rest === 'check') return channelRecord(channelEntry(await checkChannel(channel, '', '', undefined, agent), channel))
  if (channel === 'discord' && rest === 'channels') return discordChannels((await checkChannel<DiscordFound>(channel, '', '', undefined, agent)).found)
}
