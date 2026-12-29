import { Code } from '@/app/app/integrations/card-parts'

const limits = (name: string) => `They can ask ${name} to use the apps you’ve connected. They can’t approve anything, see your chats or use ${name}’s files and computer. Only you can.`
const asks = 'asks before each use of an app and leaves its files and computer alone, also when you write next'

/** What the channel cards say that depends on this app: who the people
 * somebody lets in are, and where a routine's result goes. */
export const channelWords = {
  limits,
  peopleNote: (name: string) => `${limits(name)} Where they’ve written in a channel, ${name} ${asks}.`,
  slack: {
    /** Slack looks up whoever is typed, by ID or by email. */
    checksTypedOwner: true,
    ownerId: 'member ID or email',
    ownerPlaceholder: 'U01ABC2DEF3, or your email in Slack',
    peopleHint: 'optional — comma-separated member IDs or emails',
    readerNote: (name: string) => `${name} reads and searches Slack as you, only in private with you and in your routines. It still posts as itself. Disconnect to remove this token.`,
    openNote: 'Anyone in these channels, guests and people from shared channels included, can talk to the agent with an @mention and ask it to use the apps you’ve connected. Only you can approve what it asks permission for. DMs and other channels aren’t affected.',
    guide: {
      ownerTitle: 'Say who you are',
      owner: <>Click your name in Slack, choose <strong>View full profile</strong>, then <strong>⋮ → Copy member ID</strong> (looks like <Code>U01ABC2DEF3</Code>). The email you use in Slack works too. Add anyone else who may talk to the agent under <strong>Other people who can talk to it</strong>; the agent ignores everyone else.</>,
      reader: <>With just the bot token the agent reads channels it is in and public ones, and can’t search. To let it read every channel you can see and search the workspace, copy the <strong>User OAuth Token</strong> <Code>xoxp-…</Code> from <strong>Install App</strong> into <strong>User OAuth token</strong> under <strong>Advanced</strong>. Made the app before this option existed? Update its manifest from the copy below and reinstall it first.</>,
      homeTitle: 'Where routines post',
      home: <>Scheduled tasks and notifications come to your DM with the app. To use a channel instead, invite the bot there and copy the <strong>Channel ID</strong> (like <Code>C0123ABCDEF</Code>) from the bottom of the About tab into <strong>Home channel ID</strong> under <strong>Advanced</strong>.</>,
    },
  },
  discord: { noHome: 'Your DM with the bot', ownerNote: 'What you say to it is remembered as yours, and only you can approve what it asks for.' },
  buzz: { asksOwner: true, who: 'Add your own npub and your teammates’, or open it to every community member. After saving, @mention the agent in a channel to say hello.' },
  telegram: { hearsVoiceNotes: false },
}
