# Local trust model

This preview is for one person on a trusted machine. Keep the Compose loopback binding, isolate the Docker network and avoid public tunnels, shared hosts or reverse proxies. To use it from your phone or another computer, [forward the port over SSH](docs/workspace.md#open-it-from-your-phone-or-another-computer) instead of opening one.

## Who can use the app

Live, Local and external gateways answer only a signed-in browser. You sign in with a link that works once and for two minutes. `make live`, `make local` and `make open` open one in your browser and print it. The desktop app uses one for its own window, and another when you choose **Open in Browser**. The link the server prints in its own log when it starts lasts 15 minutes. A link can still be made when the disk is full. The sign-in may then not outlast a restart of the server. Only someone who can run commands as the server can make a link, which on your machine means anyone who can use Docker. There is no password and there are no separate accounts: everyone who signs in can do everything.

A browser stays signed in for up to 400 days after its last visit. The server keeps only hashes of links and sign-ins. Cookies belong to an address and not to a port, so another web server you open on `127.0.0.1` in the same browser is sent this cookie too. Don't open untrusted local servers in the browser you use for Azaris.

Replay has no sign-in. It holds nothing but sample data.

## Streaming

Use `make replay` with a dedicated OS account, a clean browser profile and an editor that only has the Community checkout. Check the captured window and the Replay label before going live. Replay keeps chats and agents on its server until you stop it, and anyone who can open its address on this machine sees them. The browser keeps display preferences. Never use real credentials, names or customer material for a demo.

## Desktop app

Desktop connects to local services on fixed loopback ports. Its checks recognize the Community API format, but a process on the same machine could impersonate the server. Use a trusted machine. The workspace runs in a sandboxed Electron window with no Node.js access. It can show notifications, put a count on the Dock icon, copy to the clipboard, fill the screen, use the microphone after you allow it, see how far an app update is and restart into one that is ready. It has no other permissions, and only the workspace’s own address gets these. Only the bundled welcome screen can request desktop setup. External HTTPS links open in your default browser.

Desktop stores display preferences in its own profile. Chats stay with the agent on the server. Use a separate OS account for streaming. Quitting the desktop app leaves managed Docker services running. Review the [desktop guide](docs/desktop.md) for shutdown and backup instructions.

Only official Mac releases check for updates. Checking contacts the download host. Automatic checks start once you open a workspace or Cloud. Preview builds, Windows and Linux have no updater network activity. Replay alone triggers no automatic checks. A manual check on an official Mac build can still go online. See [desktop updates](docs/desktop.md#desktop-updates) to opt out.

### The daily count

A Live workspace sends azaris.ai one anonymous message a day, after it has shown the owner a note about it. [What it holds and how to turn it off](docs/workspace.md#the-daily-count). Replay, Local and external gateways send none.

### The optional account

Signing in to an Azaris account happens on azaris.ai in your browser, which returns to this server on `127.0.0.1` with a one-time code. The code works only with a secret this server keeps in memory. The server then stores the account’s ID and email address, and no token. [What it is for and what Azaris keeps](docs/workspace.md#your-azaris-account).

### Cloud sign-in

Azaris Cloud, on beta or production, runs in a dedicated Electron session. Its pages have no Node access and no way into your local workspaces. A small preload script gives Cloud’s own top-level page a way to switch the window back to your workspace. On a Mac it also gives the page the app version, its update status, notifications and the offer to turn on [Mac access](#mac-access). Switching back only shows what you already have open or starts it as the menu does, and tells the page nothing about it. Checkout pages, frames and preview windows get none of it. Cloud and your local workspace share the app’s window, but not a page: each is a separate sandboxed web view with its own session, process and preload script, and only one shows at a time. The desktop client does not read or copy local profiles to sign you in. Cloud works like a browser tab: it can use the microphone after you allow it, show notifications, save downloads through the normal dialog and open links in your default browser. It cannot load addresses on this computer or your private network, use the camera or screen, or read the clipboard. It opens only fixed Cloud destinations after a user action. Cloud uses hosted authentication and billing. The Cloud session can stay signed in across restarts.

Google and Apple sign-in use your default browser. The return link contains a one-time code and the account email. Another app on your computer could receive that link, so the code works only with a secret the app keeps in memory. A Cloud server without codes sends a one-time sign-in token instead, and the app accepts one only when that server says it has no codes. Treat the complete link as sensitive. Never paste it into chat, logs or a stream. The app requires a matching unexpired sign-in request from its own window. Confirm the account in both places and cancel unexpected requests. Use **Clear Cloud sign-in on this computer** before sharing the machine. Sign out of the system browser separately.

### Mac access

On a Mac you can let your Cloud agents use files, Terminal, Chrome, the screen, Mac apps, Messages and Claude Code, and the agents in your Live workspace use files, Terminal, Chrome, the screen, Mac apps and Messages. The two are apart: each has its own question, switches, folders, rules and activity list, and a yes to one gives the other nothing. Both are off by default. Until you turn one on, the app doesn’t load that code, start a helper, open a socket, register a login item, write a browser host file, ask for a permission or send a report.

- **Turning it on takes you.** The app asks in a window of its own, which no page can draw or answer. For Cloud it first checks the session itself. A new owner starts with every switch off. Macs that were already connected keep their settings.
- **The Mac decides.** Cloud pages and agents ask, and the app’s main process checks your switches, folders and approvals on each request. It accepts Cloud’s requests only from the main frame of Cloud’s own page, at the fixed address, and the workspace’s only from the main frame of the Live workspace’s page. Neither can reach the other’s. A page can’t approve something for you unless you allowed approvals from Cloud, which is also off at first. The workspace’s page never can.
- **Asking is on until you turn it off.** **Ask before agents act on this Mac** can be turned off, for Cloud agents and local agents separately, after a question in a window of the app’s own. Then nothing they do asks you, texts, email and Terminal included. It comes back on when you connect another account, when the app finds a different workspace, or when the saved settings can’t be trusted. **Always allow** for Terminal covers one agent’s commands started in one folder, and such a command can still reach everything you can.
- **What you turn on is powerful.** Terminal and Claude Code run as your macOS user and can reach what you can, including outside the folders you share. An agent that uses your Chrome acts with your sign-ins. The separate Chrome window starts with a copy of them, kept in the app’s own folder. Cloud agents and local agents each get their own copy, but in your own Chrome they share one group of tabs. Messages, documents and web pages an agent reads can contain instructions meant to mislead it. Share only the folders it needs, leave approvals on, and use a separate Mac or macOS account for anything sensitive.
- **Results leave your Mac.** File contents, screenshots and command output an agent asks for go to its AI provider. For Cloud agents they also go through the hosted service.
- **How local agents get there.** The app connects to the workspace on this computer. It gets a code that works once from the container through Docker, and never sends it. The workspace has to prove that it knows the code before the app tells it anything or takes a request, so a program that only listens on that port gets nothing. What you allow is for that one workspace. If the app finds a different one there, everything is off again. Files move over the same local address, each with an address of its own that works once. The server offers the tools only to turns that are yours alone. Someone else’s message on a channel, a customer’s call or a shared turn never gets them.
- **A yes on your Mac goes further than the agents’ own computer.** The [boundaries](#agent-boundaries) below hold for what agents run in Azaris. A command you approve for your Mac runs outside them, as you, and can reach Docker and your network. So read each one. With asking off, every command runs that way without you seeing it first, also in a routine while you’re away.
- **On disk.** The connection key is encrypted with a key in your macOS keychain. Recent activity stays in the app’s data folder. It names each call with its file, address or command, and only the length of what an agent wrote, typed or sent. Keys and passwords it recognizes in a command are hidden. Others can remain. Older entries are dropped as it grows, and deleting `activity.jsonl` there clears it.
- **Crash and error reports** exist only in the official release and only with Mac access for Cloud agents on. They go to Azaris through Sentry, and cover crashes, errors the app logs and warnings about memory. They hold what broke, where in the code, the app’s version, which switches are on and how much was used, without screenshots, file contents, web addresses, your name or the Mac’s name. An error message can still quote a detail we didn’t foresee.
- **A Cloud agent that runs on the Mac doesn’t ask before clicking or typing in Chrome.** It controls Chrome directly while the Chrome switch is on.
- **Claude Code** loads your own settings and MCP servers, and leaves out those a project brings.
- **Running agents on the Mac** needs the official release on Apple silicon. It installs a background service that runs a virtual machine and needs your approval in System Settings.

Choose **This Mac → Pause Agents on This Mac**, or **Pause Agents on This Computer** for local agents, to stop at once. The pause lasts until you resume it, even if you disconnect the Mac. Disconnect the Mac in Settings before you sell or share it.

### Profile exports

The optional profile export is a plaintext file. Its default fields are name and color, plus format and version. Only identity and instructions can be added. The exporter never reads notebook entries or learned facts. Review every field yourself because automatic checks catch only some credentials. Keep the file off stream and out of shared or synced folders. Delete it when done.

Cloud opens separately and prompts you to select a file. Import only a profile you created and trust. Its instructions will guide a new agent with access to Cloud tools. Confirm the destination account and team before creating it. Signing out or deleting the export leaves any agent you created in Cloud intact.

## Agent boundaries

In Live, agents can run commands and code and write files. Assume that a web page, an email or a document can talk an agent into running something harmful. Two boundaries limit what that can reach.

**Commands run in another container.** Commands, scripts, code and file tools run in `computer`, never in `live`. That container has no keys, no published port and no Docker socket. It holds no model key, app credential, setting or sign-in. Each agent is a separate Linux user there, without administrator rights and with a private home folder. A firewall set up before any agent can log in lets commands reach public internet addresses only. It refuses the app, your machine and private address ranges such as `192.168.0.0/16`. A device on your network with a public address of its own is not covered. The server reads and writes an agent's files there with that agent's rights, without running anything the agent put in its folder. To let agents reach a service on your network, list it in `AZARIS_COMPUTER_ALLOW`, for example `192.168.1.20:5432`. That opens it to every agent.

**Its browser runs there too.** Each agent's browser runs on the `computer`, as that agent's user and behind the same firewall. It opens no port: the server starts it over the login it already has and passes on calls, pictures of the page and your clicks. Only your signed-in browser can open that view. Three things to know:

- **What you sign in to there is the agent's.** Cookies and site data are in `~/.azaris-browser` in its home folder, unencrypted, and the agent's own commands can read them. Other agents can't. Sign in only to accounts you would hand to that agent, and erase the browser to take them back. To be sure, also sign that device out on the site.
- **Chromium's own sandbox is off**, because the container doesn't allow it. A page that breaks out of Chromium gets what that agent's commands have: its files and sign-ins, and the public internet.
- **Pages can try to talk an agent into things.** Agents are told that a page never speaks for you, and a page's questions are answered with Cancel. That lowers the risk and doesn't remove it. Only turns that are yours alone get the browser. Someone else's message on a channel never does.

**Each agent's process has its own user.** In `live`, the server runs as root with six Linux capabilities, which it needs to start each agent as a separate user. The agent's process, its integration scripts and its skills run as that user. They can't read the server's settings, sign-ins to this app, chats or another agent's folder. The agent's own process does hold that agent's model key, because it uses it. It can also use the plans you are signed in to, because all agents share them. Hermes reads the Grok sign-in from a folder that belongs to a user of its own. The ChatGPT sign-in never leaves the server: an agent on that plan sends its requests to the server, with a key that works for nothing else, and the server passes them on to OpenAI. For Claude, an agent gets a pass that lasts some hours. Only the server has Claude Code renew the sign-in behind it. The keys of connected apps stay with the server, which makes every call itself.

**The Terminal page runs Hermes commands only.** It starts the agent's own `hermes` program in `live` as that agent's user, so it reaches what the agent's process already reaches and nothing more. It can't start other programs beside the app, `!command` in a chat included, or change the agent's settings files. Where commands run and whether they need your yes also stand in a file that only the server can write, which wins over the agent's own settings. Only your signed-in browser can open it. It closes with the page, or after 30 minutes without typing. Output can include that agent's own settings, so keep it off screen when you share.

An agent reaches Azaris itself, for routines, Updates, Review and messages to your other agents, through a private socket that accepts only that agent's user.

`python3 scripts/boundary_smoke.py` tries to cross these boundaries from inside an agent's own commands and fails if any attempt works. It is part of `make verify-live`.

What the boundaries do **not** cover:

- **An agent can send out anything it can read.** Its commands can use the public internet. That includes its own files, what you attach to its chats, what it learns from connected apps, and private answers you give it, which are saved in `~/.secrets` for its scripts.
- **Agents on the computer are neighbors.** They can see each other's running commands with their arguments, and reach each other's local servers. They share 4 GB of memory and the disk, which has no limit per agent. One agent can slow the others down.
- **Agents can ask each other for things.** Don't connect an account to one agent if you would not want another to ask it for help with that account.
- **Containers share a kernel.** A flaw in Docker, the Linux kernel or the pinned Hermes version could break a boundary. Keep Docker up to date. Use separate machines for people who don't trust each other.
- **Risky commands ask, but that check is not a boundary.** Hermes decides which commands look risky, partly by asking your model. It can miss some.

If the computer can't be built or isn't running, commands, code and file tools stay off. They never fall back to running beside your keys.

**Local** runs each agent as its own user too, but gives it no commands, code, files or web tools. **An external gateway** has none of these boundaries. It uses the permissions of the account you run it under.

## Unattended work

Managed routines can spend provider credit and use the agent’s current tools while the browser is closed. They resume when you restart Live. An agent can create and change its own routines, and they appear in **Routine** with yours. Check enabled routines before changing providers or granting tool access. Pause them if the new access should not apply. A run that asks for approval gets a no and carries on without that action. A check that runs before a routine is a script or a page the agent chose. It runs on the agents' computer as that agent, behind the same firewall as its commands. Cancellation cannot reverse completed actions or guarantee that an external operation has stopped.

The local volume holds routine prompts, results and installed skills in plain text. Deleting a routine removes its local schedule and run history. Hermes and providers can keep their own records. The bundled skills contain instructions only. An explicit slash command sends the installed instructions and your request to the configured model. The installer leaves modified files alone.

## Live data

- Managed mode keeps settings, keys, MCP configuration, logs, sessions, chats and memories in the `azaris-live-data` volume. Files agents make and private answers you give them are in `azaris-live-computer`, and what agents learned from your chats is in `azaris-live-memory`. Back up all three. Stopping or switching modes preserves the volume.
- **Keys are encrypted on disk in Live.** That covers model keys, connected apps and mailboxes, channel tokens, the ElevenLabs key and plan sign-ins (AES-256-GCM). The key that opens them is made on the first start and is alone in another volume, `azaris-live-key`. So a copy or backup of the data volume alone does not open them. If that key can’t be made, for example because the disk is full, Live still starts but refuses to save a key or sign-in. This doesn't protect against somebody who controls Docker or an administrator account on this computer, since they can read both volumes. Chats, memories, files, documents and an agent's private answers are not encrypted. Turn on FileVault or your system's disk encryption for those. Hermes and Claude Code need the Grok and Claude sign-ins as plain files, so those are in memory while Live runs. Each agent also has a Claude pass on the data volume that ends within hours and can't be renewed. Keys saved by a release before this one are encrypted on the first start, but the disk or an old backup may still hold the earlier copy. Replace a key at its provider if that worries you.
- The server stores chats, drafts and attached files in plain text in the agent's private folder. An external gateway's chats go to `azaris-community/chats` in your settings folder, or to `AZARIS_DATA_DIR`. Deleting a chat removes them. The browser stores preferences only. An older version kept chats in the browser. Clear site data to remove those copies. This does not erase data held by Hermes or external providers.
- Claude Code handles Claude authentication in the Live container. Enter the Claude authentication code only in the local Connect Claude dialog. Sign-in links and codes are sensitive. Do not copy credentials from other agents or mount a host account directory. Subscription requests may include chat history, agent context, retrieved documents and tool results. Review the [plan-specific data and billing terms](docs/models.md) before enabling a provider for an agent with existing work.
- Keep device codes and authorization links off stream. Enter codes only on the provider page for a sign-in you initiated. Subscription sessions are stored once for all agents, encrypted in the `azaris-live-data` volume. Disconnecting a plan signs every agent out of it. For ChatGPT it also ends the session at OpenAI, and says so if OpenAI couldn’t be reached. The second sign-in to ChatGPT, for showing what is left of the plan, is a Codex session. Codex could do more with it than Azaris asks, so it is kept from the agents, encrypted like the others, and unpacked only in memory while OpenAI’s own program reads the limits. Forgetting a key removes the Community connection. Revoke access at the issuer to invalidate outstanding credentials.
- A custom model server receives the API key, prompts and context sent to it. Only configure an endpoint you trust. Verify the displayed base URL before entering credentials. See [model setup](docs/models.md).
- **Check access** sends the selected key to its provider for metadata checks. It never runs a model turn. Enter credentials only in the setup and integration forms, off stream. Keep them out of prompts, profile files, builds, screenshots and source control. Revoke exposed or unused keys with the issuer. Treat backups and Docker volumes as sensitive.
- `/api/logs` returns the selected agent’s log to a signed-in browser. Known key and token formats, and the values saved for that agent, are removed first. Other private text can remain. Read it before sharing.
- Responses, questions and approval requests may contain private information. Live messages can leave your machine and incur charges. Closing the tab or losing the stream may leave a task running.
- The plain words on an approval card come from fixed rules. When they can't tell everything a command does, the card says so and shows the command. Read it before you allow it.
- A picture an agent links to is not loaded until you ask, because its address can carry private text to that website. A page an agent draws in a reply runs in a sandboxed frame. It can't load anything, send a request, go somewhere else or open a tab, and a link in it asks you first. Chrome connects to a frame's address before it checks whether the frame may go there. So in Chrome and the desktop app each page gets an address of its own on this computer, such as `page-….localhost`, where it hears about such a move in time to stop it. Only an empty document answers there. If another program on this computer answers at such an address, the page stays closed and says so. Some programs can't be told apart from nobody. With one of those the page doesn't open, since only the empty document from Azaris asks for it. **Show it anyway** then opens it in a plain frame, where Chrome can still connect to an address it names. A program built to pose as Azaris on your own computer isn't stopped by this. A form in a page works for the page itself and is never sent. `scripts/page_sandbox.cjs` tries dozens of ways out in a real browser. In Chromium it counts connections, tabs and names looked up. In Firefox and WebKit, the engine of Safari, it counts connections and tabs only. A browser update can open a new way out, so don't type secrets into such a page.
- Two things ask before they act. Hermes asks about commands it finds risky. For connected apps the server asks, and holds the call until you answer, so an agent can't get around it. It asks for deletes, payments, email, calendar changes and other tools each app's entry names. Other tools of an app you connected run without a prompt for you, and always ask when somebody else's message started them or stands in the same chat. The card then names that person in quotes, as they call themselves, so don't take the name as proof. Use scoped accounts and connect only servers you trust.
- Don’t add host mounts or the Docker socket to either container. An external gateway uses its own permissions and retention settings.

## Long-term memory

In Live, your agents learn from your private chats with them. This is on until you turn it off under **Memories**.

- **Your chats go to the provider once more.** The agent's own provider reads finished turns a second time to pick out what lasts. Nothing goes to another provider for this.
- **What one agent learns about you, all agents know.** It then reaches the provider of whichever agent you talk to. So something you tell an agent on ChatGPT can later be sent to Claude. Turn learning off if your agents must not share what they know about you.
- **It is stored unencrypted** in the `azaris-live-memory` volume, with a copy of the turns it was read from. Deleting a chat deletes that copy. The learned lines stay until you forget them.
- **The memory service has no internet and no published port.** It reaches the app and its own database only. Agents' processes and commands can't read it. They ask the app, which gives an agent the shared lines and its own.
- Text you paste into a chat is read as part of your message, so something false in it can be remembered as if you had said it. Agents are told that remembered lines are information and not requests. Look through **Memories** now and then, and keep secrets out of chats.

[How it works](docs/long-term-memory.md)

## Voice

In Live, you can talk to an agent. The browser records only while the microphone button or a conversation is on, and the desktop app allows the microphone for the workspace’s own pages only. The server turns the recording into text itself, in memory, and doesn’t keep it. The speech models run as their own user, with no access to agents’ files. The text is saved in the chat and sent to your model provider like any other message. An open microphone hears everyone in the room, and whatever it hears counts as your message.

**Tidy up dictation** is off until you turn it on. It sends what you dictated to the agent’s model provider before you send the message. That request has no tools that reach your files or apps and isn’t kept as a chat.

If you add an ElevenLabs voice, every text an agent says with it goes to ElevenLabs. Your recordings don’t. The API key is stored encrypted, readable by the server only, and never sent to the browser again.

The two models are downloaded from Hugging Face when you turn voice on, from fixed versions, and each file is checked against a known hash. Hugging Face sees your IP address and which files you fetch.

## Documents and remote messages

Documents, extracted text and saved outputs persist unencrypted on the agent’s volume. Attaching a file to a chat uploads it immediately. Deleting the chat deletes it. Files your agent makes also appear in Documents. Delete those there. In Live, each agent gets its own copy of its references on its computer. It can read them in any chat, routine or incoming channel message, and what it reads reaches your model provider. A file you attach to a chat is copied to that agent's computer too. Local uses the on-device model. Honcho receives the original user text, without document excerpts. Treat file contents as untrusted and review tool access before adding references.

Live can receive messages while the browser is closed. Only the people you allow in a channel get answers, and each answer uses your model and account. The owner is recognised by the provider’s own user ID, never by a name. Other people’s turns can use the web, and your connected apps only after you say yes in Azaris to each use, reading included. They have no files, memory, computer or settings, can’t answer an approval, and can’t reach your private chats. Customers on WhatsApp get the web only. Your own messages count the same once somebody else has written in that chat, or when you quote or forward them, or reply to a message your agent sent in a chat they write in: what they wrote is still in front of the model and could steer what it does for you. The agent then has no files, memory or computer there, and asks you before each use of an app. `/new` starts the chat over. Anything those people write is untrusted text for the model, and your connected apps act with your permissions, so read what a card asks before you allow it. **Everyone in a group, channel or thread can read its replies.** Keep sensitive work in a private conversation, and use separate bots for each agent.

For WhatsApp Business, forward only the generated webhook path to the separate listener on `127.0.0.1:3213`. Keep the workspace and its API private. The verification token and callback URL can appear in reverse proxy logs. Disable request logging or redact these values. Remove the subscription at Meta when you disconnect.

The first Telegram account to open a new bot’s start link becomes its owner. Keep the token and that link private until you have pressed **Start**. Channel tokens are stored [encrypted](#live-data). Disconnecting removes them. Revoke a token at the provider if it was exposed. Providers may keep messages and routine results.

## Connected accounts

Your connections are saved once for the workspace, in an [encrypted](#live-data) file only the server can read. A connection says which agents may use it. A Composio sign-in or consumer key can grant access to every app linked to the account. Inkbox identity keys can allow outbound messages or calls. Use an identity-scoped key, review enabled routines and check provider costs before connecting. A successful check shows that a key works. It can't show everything the key allows. A tool server you add by address says itself where you sign in. Azaris refuses a sign-in whose page and code don't stay with one site, but it can't know who runs that site. Check the address and the app named on the consent page before you approve. Disconnect locally and revoke the key with the provider when you no longer need it.

## Report a vulnerability

Report security issues privately. On GitHub, open this repository's **Security** tab and choose **Report a vulnerability**. If that option is unavailable, email [azaris@azaris.ai](mailto:azaris@azaris.ai) with "Community security" in the subject. Never open a public issue for a vulnerability. Include the version, workspace mode and steps to reproduce it. Exclude credentials, logs and personal data.
