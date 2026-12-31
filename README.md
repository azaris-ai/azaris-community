# Azaris Community

**Azaris** runs AI agents on your own computer. Chat with them, let them do work on a computer of their own, put them on a schedule, and reach them from your phone. New here? Start with the [user guide](#user-guide).

**[User guide](#user-guide)** · **[Developer guide](#developer-guide)** · [All documentation](#documentation) · [Security](SECURITY.md) · [License](#license)

![A chat with an agent that has summed up fictional meeting notes](docs/images/chat-meeting-notes.png)

- **As many agents as your computer has memory for.** Each has its own personality, instructions, memory, documents, skills and chats.
- **A computer for your agents.** They run commands and code, browse the web and make files in a separate container, away from the keys and sign-ins you save in Azaris.
- **The AI you already pay for.** Sign in to a ChatGPT, Grok or Claude (experimental) plan, use an API key, or run a model on your own hardware.
- **Work while you’re away.** Routines run on a schedule and leave their results in **Updates**.
- **Your apps and messages.** Connect about 1,500 apps, and text your agent on Telegram, iMessage, WhatsApp, Discord, Slack or Buzz.
- **You stay in charge.** Deleting, paying and similar actions ask you first, unless you choose otherwise.

---

# User guide

## 1. Try the demo

The demo, called **Replay**, uses made-up data and scripted replies. It needs no account, key or AI plan, only [Docker Desktop](https://www.docker.com/products/docker-desktop/) or another local Docker with Compose v2.

1. Start Docker and download this repository.
2. Open the launcher in its folder:
   - **Mac:** double-click **Start Azaris.command**.
   - **Windows:** install [Git for Windows](https://git-scm.com/download/win), then double-click **Start Azaris.cmd**.
   - **Linux:** run `sh "Start Azaris.command"`. It needs `curl`.
3. Your browser opens [127.0.0.1:3210](http://127.0.0.1:3210). Choose **Summarize meeting notes**, then ask **Who owns the second item?**

The first start downloads what it needs and takes a few minutes. [More about the launcher](docs/launcher.md).

## 2. Set up your own agents

You need several GB of free disk space. Everywhere but in the Mac app for Apple silicon, you also need Docker with at least 4 GB of memory.

**On a Mac with Apple silicon,** [download Azaris](https://github.com/azaris-ai/azaris-community/releases/latest), open the file and drag Azaris to **Applications**. It replaces an Azaris app you already have, and still opens Azaris Cloud. You don’t need Docker: [the app brings it](docs/desktop.md#docker-on-a-mac).

**On an Intel Mac or Linux (x86_64),** the same download page has an installer. Both are new and not widely tested yet, so please tell us if something doesn’t work. On Linux, allow the AppImage to run in its file permissions, then open it.

**On Windows or any other computer,** build the app yourself with one command.

**To build it you also need** Git, Make, [Node.js](https://nodejs.org) 22.13 or later, [Go](https://go.dev/dl/) 1.25 or later and Python 3.10 or later.

From the repository’s folder, run:

```sh
make desktop
```

Azaris opens in its own window. Choose **Get started** and follow the steps:

1. **Name your agent.** Already have a Hermes agent? Choose **Bring it over**.
2. **Choose your AI.** Sign in to a plan or enter an API key. [How each one works](docs/models.md).
3. **Say hello.** Your agent writes first and asks what you want it to do.

Then choose where to text your agent and which apps it may use, or skip both for now.

**Prefer your browser?** Run `make live` instead. `make open` opens it again later.

**Want everything on your own hardware?** Run `make local-mac` on a Mac with [Ollama](https://ollama.com), or `make local` anywhere else. These agents chat and remember, but have no internet, apps or computer. [Local mode](docs/local-memory.md).

## 3. Everyday use

| To do this | Go here |
| --- | --- |
| Ask for something, or attach a file | **Chat**. Type `/` for skills, or press **+** for files. |
| Talk instead of typing | The microphone in **Chat**, or **Speak** in the **⋯** menu. [Voice](docs/workspace.md#talk-to-your-agent) |
| Have work done on a schedule | **Routine**. Describe it in your own words, such as “every weekday at 9, sum up my inbox”. |
| See what was done while you were away | **Updates** |
| Approve a drafted email or post | **Review**, which appears when a draft waits |
| Give an agent things to read | **Documents** |
| See or correct what an agent knows about you | **Memories** |
| Change its personality or instructions | **Files** |
| Watch or use its browser | The globe above a chat. [Your agent’s browser](docs/workspace.md#your-agents-browser) |
| See how much of your plan is left | **Usage**, in the account menu |
| Add another agent | **+** beside **Agents** |

<table>
  <tr>
    <td width="50%"><img src="docs/images/updates-routines.png" alt="Updates with the result of a Morning sales routine"></td>
    <td width="50%"><img src="docs/images/integrations.png" alt="The list of apps to connect"></td>
  </tr>
  <tr>
    <td><em>Results of a routine in Updates</em></td>
    <td><em>Apps to connect in Integrations</em></td>
  </tr>
  <tr>
    <td colspan="2"><img src="docs/images/chat-skill.png" alt="A chat that ran the /store-briefing skill"></td>
  </tr>
  <tr>
    <td colspan="2"><em>A skill called by name with <code>/store-briefing</code></em></td>
  </tr>
</table>

The [workspace guide](docs/workspace.md) covers every screen.

## 4. Connect more

- **Apps:** open **Integrations**, pick an app and choose which agents may use it. Your keys stay in the Azaris server and never reach an agent. [Apps](integrations/README.md)
- **Messages:** open **Ways to talk** to text your agent from your phone. Azaris has to keep running to receive messages. [Channels](integrations/README.md#ways-to-talk)
- **Your Mac:** in the app, **Settings → Your computer** lets agents use your files, Chrome, screen, Mac apps, Messages and Terminal. It is off until you turn it on. [What each switch allows](docs/desktop.md#let-your-agents-use-this-mac)
- **Your phone or another computer:** open the same workspace there over a private connection. [How to](docs/workspace.md#open-it-from-your-phone-or-another-computer)

## 5. Stop, update and back up

- **Stop:** closing the app leaves your agents working. Choose **Azaris → Stop Azaris on This Computer…** to stop them. For a workspace started with `make live`, run `make stop`. Your data stays either way.
- **Update:** quit the app, get the latest source with `git pull`, then run `make desktop` again. It offers to update your workspace and keeps your data.
- **Back up:** your data is in Docker volumes, or in [one folder](docs/desktop.md#docker-on-a-mac) if the Mac app brought Docker. Uninstalling Docker or deleting its volumes erases it. [What to back up](docs/hermes.md#back-up-upgrade-and-go-back)

## Stay safe

AI agents make mistakes, and a web page, document or message can mislead them. In your own workspace they can run commands, change or delete files, send messages and spend money on your plans, keys and connected accounts, also in routines while you are away.

- Set spending limits at your providers and keep backups.
- Connect only accounts you are allowed to use.
- Ask others before you record them or share their information with an AI provider.
- Don’t let a child use Azaris unsupervised.

**What Azaris sends us:** once a day, a Live workspace sends one anonymous message so we can count how many are in use. It holds the version, Mac, Windows or Linux, whether the desktop app runs it, and whether it’s the first message this week, this month or ever. It has no ID and never includes your name, chats, files or keys. Turn it off during setup, in **Settings → Account**, or with `DO_NOT_TRACK=1`. [More about the count](docs/workspace.md#the-daily-count)

**An account is optional.** Azaris works the same without one. If you create one or sign in, we learn your email address and that you use the app. The count stays anonymous and is never linked to your account. [More about the account](docs/workspace.md#your-azaris-account)

Azaris Community comes as is, without a warranty. Sections 7 and 8 of the [license](LICENSE) have the details. Read [what protects you and what doesn’t](SECURITY.md) before you connect real accounts.

## If something goes wrong

| What you see | What to do |
| --- | --- |
| Azaris says Docker isn’t running | Start Docker Desktop, wait until it is ready and try again. |
| A port is already in use | Another copy of Azaris is probably running. Quit it, or run `make stop`. |
| Commands and files are off | The agents’ computer wasn’t set up. Check your internet connection and disk space, then quit Azaris and open it again. |
| Agents are slow or stop | Each running agent takes about 400 MB. Raise the memory in **Docker Desktop → Settings → Resources**. |
| An agent doesn’t answer | Check its plan or key in **Agent settings → AI model**, then **Logs** in the **⋯** menu. |

Still stuck? Open an issue. Leave out keys and personal data. Report security problems [privately](SECURITY.md) instead.

---

# Developer guide

## Get it running

You need Go 1.25 or later, Node.js 22.13 or later with npm, Python 3.10 or later and Make. Docker is only needed for Live and Local.

```sh
make setup    # install dependencies, once
make start    # build the web app and serve it on 127.0.0.1:3210
```

This starts Replay, so you can work on most of the app without a key. For changes that show as you save, leave it running and start Vite in a second terminal:

```sh
npm --prefix apps/web run dev
```

Or work on the screens with sample data and no server at all:

```sh
npm --prefix apps/web run dev:mock
```

## Modes

| Mode | What runs | Start | Address |
| --- | --- | --- | --- |
| **Replay** | Scripted demo. No keys and no outside requests. | `make start`, or `make replay` with Docker | `127.0.0.1:3210` |
| **Live** | Real agents, with a computer, apps, channels and memory | `make live` | `127.0.0.1:3210` |
| **Local** | Ollama and Honcho on your hardware, no internet for agents | `make local-mac` or `make local` | `127.0.0.1:3211` |
| **Desktop** | The app, with a Live workspace of its own | `make desktop` | `127.0.0.1:3212` |
| **Your own Hermes** | The web app in front of a gateway you run | [Set `HERMES_BASE_URL`](docs/hermes.md#use-your-own-hermes-agent) | `127.0.0.1:3210` |

Replay and Live share a port, so stop one before you start the other. `make stop` stops both and keeps Live’s data. `make stop-local` stops Local.

## How it fits together

```text
Desktop app (Electron) or browser
        │
Go server ── serves the web app, keeps chats and keys, calls connected apps
        │
Hermes gateway, one per agent ── talks to the AI provider
        │
Agents’ computer ── a second container for commands, files and the browser
```

An agent never gets the keys of a connected app: it asks the server, which makes the call. [How Live runs an agent](docs/hermes.md#how-live-runs-an-agent) has the details, and [SECURITY.md](SECURITY.md#agent-boundaries) says what separates the parts.

| Folder | What’s in it |
| --- | --- |
| `apps/web/shared` | Screens that Azaris Community and Azaris Cloud have in common |
| `apps/web/src` | What only Community has, and what connects the shared screens to its server |
| `apps/desktop` | The Electron app. `mac/` is the code that lets agents use a Mac. |
| `apps/chrome-extension` | The extension that lets agents use tabs in your own Chrome |
| `services/local` | The Go server |
| `services/azarisd` | The helper that runs hosted agents on a Mac, in official builds only |
| `services/memory` | Long-term memory for Live |
| `integrations` | Channels, mail, and changes to Honcho |
| `packages/ui` | `@azaris/ui`: theme, avatars and icons |
| `scripts` | Builds, checks and tests |

## Check your change

| Command | What it does |
| --- | --- |
| `make verify` | The tests CI runs on every push: Go, web, desktop, extension and scripts, then a production build and a Replay smoke test |
| `make check-mac` | Checks the Mac code. Needs a Mac. |
| `make verify-live` | Runs real gateways in throwaway containers and tries to break out of an agent’s computer. Needs Docker. |
| `make verify-desktop` | Tests and starts the desktop build. Quit the app first. |
| `make preflight` | Looks for keys, personal paths and other files that don’t belong in the repository |

To run one part, use `go test ./...` in `services/local`, or `npm test` in `apps/web`, `apps/desktop` or `apps/chrome-extension`.

## Send a change

1. Read [CONTRIBUTING.md](CONTRIBUTING.md). Bug fixes are welcome. For a feature, open an issue first and wait for a yes. Coding agents follow [AGENTS.md](AGENTS.md).
2. Put a screen both apps use in `apps/web/shared`, with its test beside it. [Shared UI](docs/shared-ui.md) explains the split.
3. Use fictional data in tests, demos and screenshots.
4. Run `make verify`, and `make check-mac` if you changed the Mac code.
5. Open a pull request and agree to the [Contributor Agreement v1](CONTRIBUTING.md) in a comment. You keep ownership of your work, and Azaris LLC may use it in both Azaris Community and paid Azaris Cloud.

---

# Documentation

**Using Azaris**

- [Workspace guide](docs/workspace.md): every screen, voice, routines, and use from another device
- [Desktop app](docs/desktop.md): setup, your Mac, updates and Azaris Cloud
- [AI models](docs/models.md): plans, API keys and your own endpoint
- [Apps and channels](integrations/README.md): what each connection needs, and what waits for your OK
- [Long-term memory](docs/long-term-memory.md): what agents learn from your chats, and how to turn it off
- [Local mode](docs/local-memory.md): models and memory on your own hardware
- [Demo launcher](docs/launcher.md) and [stream rehearsal](docs/streaming.md)

**Building and running it**

- [Source, Hermes and development](docs/hermes.md): how Live works, backups, and your own gateway
- [Build the desktop app](docs/desktop.md#build-from-a-git-checkout)
- [Shared UI](docs/shared-ui.md)
- [Security](SECURITY.md): the trust model, and how to report a problem

**Azaris Cloud** is a separate, paid service that keeps agents running while your computer is off. You don’t need it to use anything here. The app can [open both](docs/desktop.md#azaris-cloud).

# License

Azaris Community is source-available under [Apache License 2.0 with the Commons Clause v1.0](LICENSE) (licensor: Azaris LLC). You can run it at home or inside your business, modify it, stream development, and share forks under those terms. Keep the license, including the Commons Clause, with your copies and mark modified files.

Selling a rebranded copy or charging for a hosted clone requires separate permission when the product or service gets all or a substantial part of its value from Azaris Community. The restriction can also cover hosting it for a client, and paid installation, support or consulting, depending on what the customer pays for. Contact [Azaris LLC](mailto:azaris@azaris.ai) about commercial licensing.

The same terms cover `@azaris/ui`. [Honcho changes](integrations/honcho/README.md) and [third-party materials](THIRD_PARTY_NOTICES.md) retain their own terms. A few small files that run beside GPL or AGPL programs are under Apache 2.0 alone, as each says at its top. See the [trademark policy](TRADEMARKS.md) for branding and the [contributor agreement](CONTRIBUTING.md) for how contributions may be used in paid Cloud.
