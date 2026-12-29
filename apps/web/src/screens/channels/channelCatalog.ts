export const LOCAL_CHANNEL_IDS = ['imessage', 'whatsapp_cloud', 'discord', 'slack', 'buzz'] as const
export type LocalChannelId = (typeof LOCAL_CHANNEL_IDS)[number]
export type ChannelId = LocalChannelId | 'telegram'

export type ChannelTile = { id: ChannelId; name: string; description: string; keywords: string }

/** The apps an agent answers in, in the order of the Ways to talk grid. */
export const CHANNEL_TILES: ChannelTile[] = [
  {
    id: 'telegram', name: 'Telegram',
    description: 'Chat with your agent through its own Telegram bot.',
    keywords: 'telegram bot dm text message channel botfather',
  },
  {
    id: 'imessage', name: 'iMessage',
    description: 'Text your agent from your phone: iPhone (iMessage) or Android (Google Messages with RCS chats on).',
    keywords: 'imessage apple text sms message iphone android rcs phone channel inkbox',
  },
  {
    id: 'whatsapp_cloud', name: 'WhatsApp Business',
    description: 'Your agent answers on your own WhatsApp Business number: your customers, or just you and the people you choose.',
    keywords: 'whatsapp business customers customer service support inbox cloud api meta business number answer customers',
  },
  {
    id: 'discord', name: 'Discord',
    description: 'Talk to your agent from a Discord server or DM via a bot.',
    keywords: 'discord server dm bot message channel',
  },
  {
    id: 'slack', name: 'Slack',
    description: 'Connect a Slack workspace for bot messages and channel routing.',
    keywords: 'slack workspace dm bot message channel',
  },
  {
    id: 'buzz', name: 'Buzz',
    description: 'Your agent joins Buzz channels as a member with its own identity.',
    keywords: 'buzz nostr community relay message channel',
  },
]

export const channelTile = (id?: string) => CHANNEL_TILES.find(tile => tile.id === id)
