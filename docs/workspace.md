# Workspace guide

This guide covers day-to-day features across Replay, Local, Live, and external Hermes workspaces.

## Work with multiple agents

Click **+** beside **Agents** to create an agent. There is no limit, but [each running agent takes memory](hermes.md#how-live-runs-an-agent). On a phone, the first screen lists your agents, and the back arrow returns to it. Right-click an agent, or open its **⋯** menu, to rename it, restart it, move it to a section, open its settings, or delete it. Drag agents to reorder them. Agents keep working while you switch between them. Sections, order, pages on the top bar and favorite models are saved on the server, so every browser shows the same ones.

A new agent speaks first. It says hello, asks what you want it to do, and saves your answer as its description. That first message is one ordinary model turn. If it fails, for example because of a wrong key, the agent says hello the next time you open it. An agent you had before an upgrade, or wrote to first, doesn’t introduce itself.

- Managed agents each have their own Hermes process, keys, sessions and profile files. Connected apps belong to the workspace, and each says which agents can use it. They share your plan sign-ins. A new agent follows the main agent's connection and model until you pick a model for it. All configured agents start with the workspace. The first agent keeps your existing profile and cannot be deleted.
- Replay gives each agent separate sample files and chats. Agents there don’t speak first. Additional agents and chats disappear when the server stops.
- An external gateway has one profile. Manage it on its host.

Deleting a managed agent erases its local profile, its chats and its folder on the agents' computer. It does not revoke provider access.

## Rehearse a stream

Follow the [stream rehearsal](streaming.md) with a clean browser profile and **Replay**. In the composer, click **Replay** and choose **Summarize meeting notes**, then **Who owns the second item?** Try `/ask` for a question, `/approve` for a simulated approval, and `/interrupt` or `/error` for failure states. Other prompts get scripted replies. Sample file edits reset when the server stops. Integrations are read-only.

## Skills and routines

**Files → Skills** lists the playbooks an agent has: the ones that come with Azaris, the ones your agent writes for itself, and those you share. A Live agent reads them when they fit a request. You can also call one by name. Type `/` in Chat, select `/store-briefing`, and send it to see a fictional sales report. You can add context after the command. Replay returns a fixed example for each of the six bundled skills.

In **Routine**, say what your agent should do and when, in your own words. The agent drafts the routine and shows a short summary with the time and where results go. Nothing runs until you choose **Create routine**. You can also ask for a routine in Chat. Choose **Edit** to change the name, prompt, schedule or delivery. A schedule can be an interval such as `every 30m`, a cron expression such as `0 9 * * 1-5`, or one time such as `2h` or `2027-01-04T09:00`. Each card shows the next and last run, the number of runs, the model, and what the last seven days came to. **Open run** opens the run as a chat you can carry on.

A routine can check something before it wakes your agent: a web page, or a script in the agent's `~/scripts` folder. While nothing changed, the agent sleeps and the check uses no model. Ask your agent to set one up. In Live, checks run on the agents' computer.

Results land in **Updates**, above the chat search, with notes your agent leaves you. A connected channel can receive them too. Clearing an update removes it for good. Deleting a routine keeps its results.

- Keep the computer awake and the server running. You can close the browser. When clocks change, a missing hour is skipped and a set time in the repeated hour runs only once. A run missed while Azaris was stopped or the computer slept is made up for afterwards when it is still recent. Otherwise its card says it was missed.
- Replay keeps skills, schedules, and results in memory until the server stops. For an external gateway, manage these features on the gateway itself.
- In managed mode, each run can cost money and use connected tools. Nobody can approve a risky step during a run, so your agent gets a no, carries on without that step and says what is left.
- Open a skill to edit it, see its history, share it with all your agents or remove it. An edit to a shared skill reaches every agent that has it. You can add back a removed bundled or shared skill. Store Briefing, for the demo store, starts out removed in Live. Removing one that lives on a single agent deletes it. A routine that uses the command of a removed skill fails until you add it back.
- A skill is only instructions. Connect tools separately under **Integrations**.

## Follow what your agent does

- **Review** holds the drafts your agent leaves for you: emails, messages and posts. Its tab appears while a draft waits. At other times it is in the **⋯** menu. Edit one, choose **Send**, ask for a change, or choose **Don't send**. Your agent sends it with its own tools ten seconds after you approve. Until then you can undo it. A draft it couldn't send or rewrite comes back to you. For a reply, it lists who is on the conversation, and Azaris asks you again before the reply goes to anyone else.
- **Activity**, in the **⋯** menu, lists every session of the agent: chats, channels, routines, sub-agents and the Terminal page. Open one to read it.
- **Terminal** runs Hermes commands for the open agent in Live, such as `status` or `hermes chat`. It is not a shell, and it can't change settings that Azaris manages: use **AI model**, **Integrations** and **Files** for those.
- **Logs** shows the end of the agent's own log files in Live and Local. **Auto** keeps them current.
- **Usage**, in the account menu, shows the plans you are signed in to. Each limit of a ChatGPT or Claude plan has its own bar, with the share that is left, the time until it is full again and a line where even use would be. ChatGPT needs [a second sign-in](models.md#chatgpt) for that, and until then the page links to where OpenAI shows it. Your agents share these limits. The same opens from the chat, with the button next to the model. For a Grok plan the page links to where Grok shows it. With more than one agent, the page also says which of them used most of each plan in the last 7 days. These shares are estimates from the agents' own records: a chat used in that time counts whole, answers count more than input, and input that is read again counts less. For an agent on an API key, or without a plan, the page also adds up tokens and estimated cost by day, model and channel. Costs are estimates at list prices. Your provider's bill is what counts.

## Your agent's browser

In Live, every agent has a browser of its own. Choose the globe above a chat to see it and use it with your agent. Your agent opens it by itself when a page needs clicking, typing or a sign-in.

When a site asks for a password, a code or a check that you are a person, your agent asks you to do that step. Open the browser, do it on the page and tell your agent to go on. The site stays signed in for that agent, also after a restart. Your agent can use whatever you sign in to there, so sign in only to what it needs.

- Drag the panel's left edge to make it larger. **⌖** goes back to the tab your agent is using.
- Files a page downloads are in **Downloads** in the agent's files. An agent can also give a page files of its own.
- When a page asks to confirm something and you aren't using the browser, the answer is Cancel, unless your agent says yes for something you asked for.
- The trash can erases the browser: its tabs, sign-ins and history. Downloaded files stay.
- A browser takes 400 MB to 1.5 GB of memory. Up to three run at once, with up to eight tabs that an agent opens. One closes after ten minutes without use and opens the same pages again.
- Some sites turn away browsers like this one. It has no camera, microphone or sound.

## Workspace controls

The **⋯** menu holds the pages that are not on the bar. Right-click a page there and choose **Add to top bar**, or right-click one on the bar to take it off. On a phone, press and hold. The account row at the bottom of the sidebar opens account settings. On a phone, tap an agent to find its chats and page shortcuts. In a demo, the model button identifies Replay. The Medium effort indicator explains that replies are scripted and no model runs.

**Memories** shows what your agent knows about you (`USER.md`) and its own notes (`MEMORY.md`), how full each one is, and what changed lately with an **Undo**. When a notebook is full the agent has to shorten it to add more. You edit both files in **Files → Memory**.

**Files** holds what an agent is made of: who it is and what it knows about you, its instructions, its memory and its skills. A file you are editing keeps a dot until you save, even when you open another page. Instructions reach a Live agent the next time it starts, so saving offers **Restart**. In Live, the switch at the top changes from these files to the agent's computer, where you can look through its home folder and edit text files.

**History** keeps up to 50 nonempty revisions per file on this device, including notebook text and changes your agent made. **Restore this** puts a version back at once and keeps the one it replaced. Managed revisions live under each agent's `$HERMES_HOME/.azaris/file-history/`. Replay keeps revisions only in memory. Clearing Honcho leaves the notebook and these revisions intact.

**Preferences** lets you turn suggested replies on or off and choose the **Sidebar layout**: your agents beside the open agent's chats, your agents as faces beside those chats, or one list with each agent's chats under it. Your agent writes them for each reply. Selecting one sends the text as a regular message. Notifications name the agent, show the start of its message and open that chat when you click them. In a browser they are off until you turn them on, and Azaris offers once, after the first reply. In the desktop app they are on, with a count on the Dock icon. Turn them off before sharing your screen.

## The daily count

So that we know how many people use Azaris, each Live workspace sends `https://azaris.ai/api/workspace-count` one message a day. This is all of it:

```json
{"version":"0.8.0","system":"mac","app":true,"week":false,"month":false,"new":false}
```

`app` says whether the desktop app runs the workspace. `week`, `month` and `new` say whether this is its first message this week, this month or ever. The message has no ID, so we can’t tell which ones come from the same workspace, and we keep only totals for each day. As with any web request, your IP address reaches our host. We use it in memory to limit how often one address is counted, and don’t save it with the count.

Nothing is sent until Azaris has shown you a note about it, during setup or above your chat. To turn it off, use the link in that note or **Settings → Account → Count this workspace**. Setting `DO_NOT_TRACK=1` where you run `make live` or start the app turns it off too. The demo, the private local version and workspaces on an external gateway never send it. The code is in [`count.go`](../services/local/count.go).

## Your Azaris account

You don’t need an account, and nothing is held back without one. If you want one, it’s free: choose **Create account or sign in** at the end of setup or in **Settings → Account**. It’s the same kind of account Azaris Cloud uses, so you can move there later without signing up again.

You sign in on azaris.ai in your own browser, which then comes back to `127.0.0.1`. Your workspace gets your account’s ID and email address and keeps them in `account.json` in its data. It gets no password or token, so it can’t open your Azaris Cloud. Azaris keeps your account, the date you first used it here, whether you already used Cloud, and whether you made the account for this app. Your agents, chats, files and keys are not sent, and the daily count is never linked to your account.

Azaris works offline when you’re signed in. **Sign out of Azaris account** removes the account from this computer. It doesn’t delete the account or anything in your workspace. The demo, the private local version and workspaces on an external gateway have no account. The code is in [`account.go`](../services/local/account.go).

## Open it from your phone or another computer

Azaris answers only on the machine it runs on. It opens no port to your network and refuses any address other than `127.0.0.1` or `localhost`, so a reverse proxy or a public tunnel won’t work. To reach it from somewhere else, forward the port over SSH. The connection stays private and nothing changes in Azaris.

1. Turn on SSH on the machine that runs Azaris. On a Mac, that is **System Settings → General → Sharing → Remote Login**. The other device must be able to reach it: on the same network, or through a private VPN such as Tailscale or WireGuard.
2. On the other computer, forward the port. Use the same number on both sides: 3210 for `make live`, 3211 for Local, 3212 for the desktop app.

   ```sh
   ssh -N -L 3210:127.0.0.1:3210 you@your-computer
   ```

3. On the machine that runs Azaris, or in a second SSH session, run `BROWSER=none make open` for a sign-in link. It also works for the desktop app and Local. Without a source checkout, open the forwarded address first. Its sign-in page shows the command.
4. Open the link on the other device within two minutes. It works once. Later visits need only the forwarded port.

On a phone, use an SSH app that can forward a local port. Add the same forward, connect, then open the sign-in link in the phone’s browser. Phones pause apps in the background, so you may have to reopen the SSH app first. **Add to Home Screen** gives you an icon.

A forwarded device signs in as you and can do everything you can. Signing in is remembered per browser, so don’t forward to a device you share.

## Chat and documents

- **Stop** requests cancellation. Completed actions and charges can remain. Messages you send while the agent replies wait in a queue and run in order. When the agent has asked you something, what you type is the answer. You can remove them, or stop the reply and send one now. The queue and unsent drafts survive a reload and a restart.
- **Reload** or open the workspace in another browser to rejoin a running reply or a pending question. Replies run on the server for up to two hours, in several chats and agents at once. Closing the browser changes nothing. If the server restarts mid-reply, the agent picks up where it left off. A reply refused because your AI plan hit its usage limit is tried again after the limit resets, for up to 12 hours. The line above the chat says when, and **Cancel** calls it off.
- **Pictures and pages** in a reply: a picture on a website loads only when you choose **Show picture**. A small page the agent draws, such as a chart, runs in a frame that can't reach the app or the internet. In Chrome that frame has an address of its own on this computer, `page-….localhost`. If another program uses that address, the page asks before it opens. Forms in a page work inside it and are never sent anywhere.
- **Documents** in Local and Live stores up to 5,000 files per agent, 30 MiB each and 3 GiB total. Upload TXT, Markdown, CSV, PDF or DOCX files, or a whole folder of them. A Live agent gets its own copy of every reference: the full text to read and search, and the original PDF or Word file on its computer. Agents in Local get up to five matching excerpts with each message instead. Ask for sources and check the original file. In Live, scanned pages are read with Tesseract, which knows English and can misread. Agents in Local get no text from scans. Complex PDFs can have incomplete text, and DOCX extraction reads the main body only. A file whose text could not all be read says “Partly read”, and the agent is told to use the original. A file with the name of an earlier one in the same folder replaces it. PDF, Word, spreadsheet, Markdown, image, audio and video files open in the page.
- **Attach files** in Chat with the **+** button, by pasting or by dropping them, up to 20 in a message and 25 MB each. In Live the agent gets each file on its computer, and sees pictures when its model can. It also gets the first 24,000 characters of text with the message, at most 12,000 from one file. **Documents** lists them under **Attached in chat**, and files your agent hands over under **Made by**. Star one there to keep it under **Final**.
- **Replay** has sample documents. Files you add there stay in the tab and are gone when you reload. Avoid opening personal folders on stream.

## Talk to your agent

In **Live**, you can speak instead of typing. The first time, Azaris offers to download two speech models, about 1 GB. They run in the Live container and are shared by all your agents.

- **Dictate** with the microphone button. Your words appear in the message box as you pause, so you can edit before you send. **Esc** stops.
- **Listen** under a reply reads it aloud.
- **Talk** opens a conversation. Speak, pause, and the agent answers aloud. Talk over it to interrupt. What you both say is saved in the chat. The call at the top of the chat has buttons for the agent’s voice, your microphone and hanging up. Leaving the chat ends the conversation.
- **Speak**, in the **⋯** menu, is the same chat on the whole screen. You can also open it from a call with **Open Azaris mode**. **Exit** goes back to the chat, and a call goes on. Files you add there go along with the next thing you say.
- **Answer aloud** when the agent asks. It reads an approval or a question out, then listens. Only a clear yes or no after that counts, and a yes allows it once. Anything else waits as a message, and the approval stays open. Passwords and keys are typed in the box on screen. The microphone is off until you’re done.
- **Agent settings → Voice** sets the language and voice, how an agent answers when you talk, what it says while it works, and names to listen for. You can also remove the models there. English, Spanish, French, Italian and Brazilian Portuguese have built-in voices. German, Russian and Dutch need a voice of your own.
- **Voice notes** sent to your agent on Telegram and other channels are turned into text with the same models. The recording stays with the chat, like any file you send.
- **Settings → Voices** adds your own ElevenLabs voices with your API key.
- **Settings → Preferences** sets how long Speak waits before it answers, the thinking sound, the colours, and **Tidy up dictation**. This browser keeps them.

**Quick replies** use a smaller model when you talk: GPT-5.4 mini with an OpenAI key and Claude Haiku 4.5 with an Anthropic key. With a plan or another key, the agent's own model answers with less thinking. If the smaller one isn't available to you, the agent's own model answers. **Full model** always uses the model from the chat.

Your voice is turned into text on the machine that runs Azaris, and the recording isn’t kept. The text goes to your AI model like any other message, and once more if you turned on **Tidy up dictation**. What an agent says is only sent to another company, as text, if you gave it an ElevenLabs voice. The models use up to about 2 GB of memory while you talk and unload after ten minutes. If Docker has little memory, the agent and voice can run short together.

Voice needs the managed Live workspace. It isn’t available in Local, in Replay or with an external gateway.

## Ways to talk

**Ways to talk** lists messaging channels. **Integrations** lists the [apps your agents can use](../integrations/README.md). You connect one once and choose which agents get it. Searching for a messaging app in Integrations also gives you a shortcut to Ways to talk.

In **Live**, select an agent, configure its model, and choose [a messaging channel](../integrations/README.md#ways-to-talk). Telegram, iMessage via Inkbox, WhatsApp Business, Discord, Slack, and Buzz run through the local server using accounts you provide. Keep Live running to receive texts. You decide who else may write, and only you can approve what the agent asks for. WhatsApp needs an HTTPS tunnel.

Live connects to external services. A message can spend model credits and use your agent's tools and documents. Channels need an agent that runs in Live. They can’t be connected in Replay, with an external gateway, or in the offline Ollama workspace.

## Start a live agent

1. Run `make live`. It opens in your browser, signed in. Choose an agent. `make open` opens it again. In **Agent settings → AI model**, [connect a plan or key](models.md). You can use ChatGPT, Grok, or Claude Code (experimental) through Hermes, or enter an API key for OpenAI, OpenRouter, Anthropic, xAI, or a configured OpenAI-compatible endpoint.
2. Pick the model from the list. Wait until the status says **Running**, then send a short message. The connection indicator checks the gateway. Only an actual reply confirms model access. Your provider may charge for usage.
3. Use **Files** to edit who your agent is (`SOUL.md`), what it knows about you (`USER.md`) or its instructions (`HERMES.md`). Choose **Restart** after saving so that every chat picks up the change. The name, badge and avatar are set in **Agent settings → Profile**.
4. Ask for something that needs a file, such as a short report. Your agent can run commands and code and write files on [a computer of its own](hermes.md#how-live-runs-an-agent). A file it hands over appears in the chat and in **Documents**.
5. Open **Integrations** and [connect an app](../integrations/README.md). Your agents can use it from their next message, without a new chat. To text your agent, use **Ways to talk**. You can change settings while the agent works. They take effect when it finishes.
6. Switch saved connections from chat or manage them in **AI model**. Changing the model affects all chats, routines, and connected messaging channels for this agent. It takes effect when the agent finishes what it is doing.

Live and Local keep chats on the server, in the agent's private folder, so every browser shows the same list. Chats from an older version move there the first time you open that browser. Replay keeps chats until its server stops. Search, rename, pin, archive or delete them in the conversation list. Hermes retains its own logs and memories. Read the [local trust model](../SECURITY.md) before connecting real accounts.
