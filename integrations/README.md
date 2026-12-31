# Apps and channels

Open **Integrations** to connect the apps your agents work with. You connect an app once, for the whole workspace, and choose which agents can use it on its card or in an agent's settings. Your agents can use it from their next message.

Generic-icon builds use local initials and utility icons in every mode. They never request logos from a provider. In builds with original artwork, Live may fetch additional logos from `logos.composio.dev` as tools come into view. Those requests include the toolkit identifier and your IP address. Replay and Local always use bundled artwork or initials. The marks belong to their respective owners.

## How it works

The Azaris server keeps every key and sign-in and makes every call to an app itself. Your agents get the tools, never the keys. In Live the file with your connections is [encrypted on disk](../SECURITY.md#live-data). If you run the server from source without `AZARIS_KEY_DIR`, it isn't. Protect the computer and its backups either way.

Some tools wait for you. Deleting, paying, sending money and similar actions show a card in the chat, and nothing happens until you answer it. Emails and calendar changes always do. The server holds the call back, so an agent can't skip the question. Where the card offers it, **Always** remembers your answer for that agent. You can take it back on the app's card under **Allowed without asking**. When you write from a private chat in a channel, it asks you there. A routine, or a message from somebody else, has nobody to ask, so it can't do these things.

**Kalshi can trade without asking.** Only if you choose **Trade on its own, within limits** on its card. Your agent then places and cancels orders with real money, also in routines. Your limits count what it buys, not what it sells or cancels. They cap what it can spend and don't prevent losses. Turning it off doesn't undo a trade, so check open orders at Kalshi.

Some cards also have a switch, such as **Allow deleting and clearing** or **Allow writes**. While it is off, your agents don't get those tools at all.

Local mode has no internet, so it can't connect apps. Replay shows the cards without connecting anything.

## Connect an app

Each card says what the app needs:

- **A key or token.** Notion, GitHub, Airtable, Stripe and many others. The card links to the page that makes one. The key is checked before it is saved.
- **A sign-in.** The app's own page opens in a new tab, and the card updates when you approve. A few apps can only return to `127.0.0.1`. For those, copy the address from the tab that didn't load into the card.
- **A code.** Microsoft 365 shows a short code to enter on Microsoft's page.
- **Your Composio account.** Gmail, Google Calendar, Jira and about 1,400 more. Choose **Sign in with Composio** once, on any of these cards, and approve on Composio's page. A free account is enough. Then **Connect** opens the app's own sign-in. To use a key instead, open **For You → AI Clients** in [Composio's dashboard](https://dashboard.composio.dev), choose any client and copy its consumer key. Composio calls Azaris unverified, because it runs on your computer. That's expected if you started the sign-in in Azaris. Before a sign-in, Azaris looks up its own app description at `azaris.ai/oauth/client.json`. That request holds nothing about you beyond your IP address. To remove an app again, remove it in Composio's dashboard.

GitHub, Shopify, Supabase, Microsoft 365, email and a few others take several accounts. Each has its own name and its own list of agents.

**Email (IMAP)** works with iCloud, Yahoo, AOL, Fastmail, Zoho, Namecheap or any mailbox with IMAP and SMTP, up to ten. Your agent reads, searches, drafts and sends, and can save and attach files up to 25 MB. You see every email before it goes out, with the names of its files.

**Apple Calendar** uses an app-specific password. If your iCloud mailbox is already connected, the calendar can use the same one.

**Custom MCP server** adds up to five servers of your own over public HTTPS, with a sign-in, a secret address or an API key. Your agent asks before a tool that sends, pays, deletes or changes data, going by the tool's name and what the server says about it. Only connect servers you trust.

Azaris signs in at many apps as itself. An app can refuse that. DocuSign and Spotify need a free app of your own, and their cards walk you through it.

Disconnecting deletes the saved key or sign-in here. Revoke it at the app too if you no longer need it.

The list of apps ships with Azaris and searching it sends nothing. It comes from the [Composio toolkit list](https://github.com/ComposioHQ/composio/blob/26158917c90e837307fa084db0065c54b7b4cf9d/docs/public/data/toolkits-list.json), under the [upstream MIT notice](../apps/web/public/composio-LICENSE.txt). Run `python3 scripts/refresh_toolkits.py --check` to verify it online. For updates, review the pinned revision, hashes and terms in the script before regenerating the list.

**Request an integration** and **Request an app** let you copy feedback or review an issue draft on GitHub. Opening a draft shares its text with GitHub. You decide whether to post it. Keep private information and credentials out of feedback.

## Ways to talk

Run **Live**, select an agent and open **Ways to talk**. Pick an app and follow the steps in its window. A green dot means the channel works. An amber one means it needs you: open it to see why.

Channels run on this computer, without a server of ours in between. You use your own accounts with each provider, on their plans and terms. Keep the computer awake and Live running to receive messages.

**Who can talk to it.** You are the owner: your chats keep their history and memory, and can use everything the agent can. Add other people by ID, or open a Slack or Discord channel, a Buzz community or a WhatsApp number to more people.

| | Can use | Can’t |
| --- | --- | --- |
| You, in a private chat | Everything | |
| You, in a group or channel where only you have written | The web, your connected apps, files and the computer | Read or add to memory. Others are reading. |
| You, where other people have written too | The web, and your connected apps once you say yes to each use | Use files, memory or the computer. What they wrote could tell the agent what to do. |
| Other people | The web, and your connected apps once you say yes to each use | Approve anything, change settings, see your chats, or use files, memory or the computer |
| Customers on WhatsApp Business | The web, and passing a message to you | Everything else |

Connected apps act with your accounts. When somebody else’s message makes the agent use one, even just to look something up, it waits for your yes in Azaris. Remove an app the agent shouldn’t use for them, or give those people an agent of their own. That goes for everything in a chat after somebody else has written there, your own messages included. A message of yours counts the same when you quote or forward somebody else in it, or reply to a message the agent sent in a chat where others write. Replying to your own message changes nothing. `/new` starts the chat over: it is yours again until somebody else writes.

**What it does everywhere**

- Every private chat, group, channel and thread keeps its own conversation.
- Pictures and files work in both directions. Voice notes are turned into text on this computer once the [voice models](../docs/workspace.md#talk-to-your-agent) are downloaded, up to the first 10 minutes of each. Without them the agent gets the file and asks for the message in writing.
- When it needs an approval or an answer, it asks you in the channel. It shows the whole command, or lets you only refuse one that is too long to show. In a group only your answer counts, sent as a reply to the question.
- `/new` starts over, `/stop` stops the current reply, `/status` and `/help` do what they say. In Slack, type them without the slash after the bot’s name.
- Long replies arrive as several messages.
- If Azaris stops in the middle of a reply, whoever was waiting hears so when it is back.
- iMessages, Telegram and WhatsApp messages you send while the computer is asleep are answered when it wakes up. Slack, Discord and Buzz don’t hold messages for an app that is away, so write those again.
- Routines and the agent’s own notes to you can go to any connected channel.

Live stores tokens [encrypted](../SECURITY.md#live-data) and never shows them again. Give each agent its own bot: two programs on one bot lose each other’s messages. **Disconnect** removes the token here. Revoke it at the provider too.

### Telegram

Make a bot with [@BotFather](https://t.me/BotFather), paste its token, and press **Start** in the chat that opens. That first tap makes the chat yours, so keep the link to yourself until then. Add the bot to a group to use it there. If it should read every group message, turn privacy mode off in BotFather, then remove the bot from the group and add it back. Topics in a group are separate conversations.

### Slack

**Create the Slack app** opens Slack with the app filled in. It uses Socket Mode, so nothing has to be public. Install it, then paste the bot token, an app-level token with `connections:write`, and your member ID or the email you use in Slack. In a channel, mention the bot: it answers in a thread. A Slack app made for an earlier version hears private messages only. Update it from the manifest in the setup guide and reinstall it to add channels and files.

In private with you and in your routines, the agent can also list channels and people, read public channels and the ones it was invited to, and post in them. To let it search, and read every channel you can see, paste the app’s **User OAuth Token** under **Advanced**. It reads as you with that token and still posts as itself. Other people who talk to the agent can’t use any of this.

### Discord

Make a bot in the [Developer Portal](https://discord.com/developers/applications) and paste its token. Azaris turns on Message Content, which the bot needs to read messages, finds your account from the token, and gives you the link that adds the bot to your server.

### iMessage

This uses your own [Inkbox](https://inkbox.ai/docs/capabilities/imessage) account and its prices. Create an identity with iMessage, connect your phone there, and paste a key for that identity only, its ID and your phone number. Texts are checked about every ten seconds. Files up to 10 MB are stored at Inkbox, which sends them from there. Group chats and phone calls are not available.

### WhatsApp Business

Use a phone number in [Meta’s Cloud API](https://developers.facebook.com/docs/whatsapp/cloud-api/get-started). Choose whether anyone who writes is a customer, or only you and the people you list get answers.

Meta delivers messages to a public HTTPS address, so you need a tunnel or reverse proxy you control. Forward **only the webhook path** shown in the card to `127.0.0.1:3213`, with the query string, body and signature header unchanged. Nothing else in Azaris answers there. Never expose the workspace port. WhatsApp lets a business write only within 24 hours of the other person’s last message. One that reaches Azaris later than that goes to your Updates instead.

### Buzz

Give the agent an identity of its own in [Buzz](https://buzz.xyz) and add it to the channels it should work in. **Everyone in a channel can read its replies.** The Live image builds [Block’s Buzz CLI](https://github.com/block/buzz/tree/main/crates/buzz-cli), so the first image build can take several minutes. Communities that require another sign-in may refuse a key alone.

### Set up an agent inbox

1. Open **Integrations → Inkbox**. [Create an Inkbox account or sign in](https://inkbox.ai/console) and choose or create an identity.
2. Create a key scoped to that identity. Keep admin keys out of Community. Paste it into **Identity key** and select **Connect**.
3. Ask your agent which inbox tools it has. [Inkbox MCP](https://inkbox.ai/integrations) can send messages and place calls on your account. Some channels need a dedicated number or paid plan. To text your agent, use **Ways to talk → iMessage**.

**Replay and offline Local** show setup instructions without accepting remote keys. Opening an account link leaves Community and can reveal personal information. Do that off stream. Never paste keys in chat.

## External Hermes

Connect apps to an external gateway in its own Hermes. For a personal account, authorize [Composio Connect](https://docs.composio.dev/docs/composio-connect) in Hermes. Use a separate profile from your stream. Review the requested access before connecting real apps.

```sh
hermes mcp add composio --url https://connect.composio.dev/mcp --auth oauth
hermes mcp test composio
```

If you operate a developer project, use its [toolkit-specific MCP endpoint](https://docs.composio.dev/docs/single-toolkit-mcp) and the authentication method generated for that endpoint instead. Keep tokens in the provider or Hermes secret store. Never paste them into chat or a frontend environment file.

This optional connection uses your account, permissions and billing. It may send data outside your machine or perform actions in connected apps. It has not been tested against a live Composio account. Community does not supply shared accounts, an OAuth relay or phone service.
