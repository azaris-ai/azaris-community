# Source, external Hermes, and development

## Run from source

Use Go 1.25+, Node.js 22.13+ with npm, and Make. Install once, then start:

```sh
make setup
make start
```

Open [127.0.0.1:3210](http://127.0.0.1:3210). The native server uses Replay unless you configure a Hermes base URL. With an external gateway, open the sign-in link the server prints instead. Stop with `Ctrl+C`.

With Docker Compose and without Make, run `docker compose up --build` for Replay or `docker compose -f compose.live.yaml up --build` for Live. For a Live sign-in link, run `docker compose -f compose.live.yaml exec live azaris open-link`. With Make, `make open` opens it in your browser. Stop the active project before switching—both use port `3210`. Reload the browser tab when switching modes.

## How Live runs an agent

Live uses two containers from one Dockerfile.

- **`live`** has the web app, the server and one Hermes gateway per agent. The server runs as root with a few capabilities so that it can start each gateway as its own user, `h01` to `h999`. A gateway's settings, keys, sessions and memory belong to that user.
- **`computer`** is where commands, code and file tools run. Hermes reaches it over SSH with one key per agent. Each agent is a user there, `a01` to `a999`, with a home folder in `/data`. It can install Python and Node packages for itself. Programs left running stop when the container does. If it can't be built, `make live` starts Azaris without it. Commands and files are then off, and the app says so until `make live` can build it.
- **`memory`** and its database **`memory-db`** keep [what agents learn from your chats](long-term-memory.md). They have no internet and no published port. `make live` sets them up last, and Azaris works without them.

An agent's tools in Live are commands, files, code, web search and reading, images, image generation when the connected provider has it, helpers that work in parallel, skills, a to-do list, memory, past conversations and questions to you. The web tools open pages as text. For pages that need clicking or a sign-in, each agent has [a browser](workspace.md#your-agents-browser): the Chromium that comes with Hermes, run on the agents' computer as the agent's own user. It starts when it is used and closes after ten idle minutes, and up to three run at once. A small MCP server inside the Go binary adds routines, Updates, Review, chats, sharing a file, asking you privately for a password or key, its persona and messages to your other agents. It can also make a new agent, once you say yes to a card with its name and job. The gateway starts `azaris agent-tools`, which passes each request over a Unix socket that only that agent's user may open.

There is no limit on agents. Each running agent takes about 400 MB of memory. When Docker is almost out of it, the **New agent** window says so. Stop an agent you don't need, or raise the memory in Docker Desktop → Settings → Resources.

`SOUL.md` starts with a block that Azaris keeps up to date with the agent's name, your name, your time zone and how to use its tools. **Files** shows only your own text below that block. Changing the name or updating the app rewrites the block and leaves your text alone.

`/api/agent/power` restarts, stops or starts the selected agent, and `/api/logs` returns its log with secrets removed. All three end the replies that are running, and those don't continue by themselves. A stopped agent stays stopped after the app restarts.

A new agent follows the main agent's connection and model until you pick a model for it. You sign in to a plan once, and every agent can use it.

Commands on the agents' computer use your time zone from **Settings**. A change reaches new commands within a few seconds.

The [local trust model](../SECURITY.md#agent-boundaries) says what the containers protect and what they don't.

### Reach a service on your network

Commands can reach public addresses only. To allow a private one, start Live with its address and port:

```sh
AZARIS_COMPUTER_ALLOW="192.168.1.20:5432" make live
```

Separate several with commas. Every agent can then reach them.

### Back up, upgrade and go back

Back up three volumes: `azaris-community-live_azaris-live-data` for settings, keys, chats and notes, `azaris-community-live_azaris-live-computer` for the agents' own files, and `azaris-community-live_azaris-live-memory` for what they learned from your chats. The desktop app's volumes start with `azaris-community-desktop-live` instead. Stop Live first.

Saved keys in the first volume are encrypted. What opens them is in one of its own, `azaris-community-live_azaris-live-key`. Back it up too, but keep that copy somewhere else, or the backup opens itself. Without it everything else comes back, and you enter your keys and sign in to your plans again. Azaris then sets the old files aside with `.locked` at the end of their names. If you find the key later, stop Live, put it back and remove that ending.

The first start after an upgrade gives existing files to the new users. Nothing is copied or removed. To go back to release 0.6 or earlier, stop Live, then decrypt the keys and hand the files back:

```sh
docker run --rm --user 0 -v azaris-community-live_azaris-live-data:/var/lib/azaris \
  -v azaris-community-live_azaris-live-key:/var/lib/azaris-key -e AZARIS_KEY_DIR=/var/lib/azaris-key \
  azaris-community-live:local unseal
docker run --rm --user 0 -v azaris-community-live_azaris-live-data:/v \
  --entrypoint chown azaris-community-live:local -hR 10000:10000 /v
```

An earlier release doesn't know everything this one saves. Nothing of it is deleted, and it is back when you upgrade again:

- **Chats** are kept by the server now, not in the browser. An earlier release shows an empty list.
- **Plans** need a new sign-in for each agent. Remove the links to the shared one first: run the second command above with `find` in place of `chown`, and `/v -lname '*/plans/shared/*' -delete` in place of what follows the image.
- **Connected apps**, mail and calendar have to be connected again.
- **Routines** that repeat monthly, on chosen weekdays or every few minutes don't show and don't run.
- **Agents:** it won't start with more than four. Delete the others first.
- **Files** on the agents' computer stay in their volume, unused, and so does what agents learned from your chats.

## Use your own Hermes agent

Use a dedicated, minimally privileged Hermes profile. Configure a model in Hermes and enable its API server. See the [Hermes project](https://github.com/NousResearch/hermes-agent) for setup. For a first test, disable tools and long-term memory. Verify that your gateway is reachable at its local port. Set `HERMES_API_KEY` to the gateway's `API_SERVER_KEY` in a private terminal or through a secret manager. The key is distinct from a model provider key.

After `make setup`, this example builds the UI before prompting for a key. It uses a subshell so the secret leaves your shell environment when the server stops:

```sh
make web
(
  cd services/local || exit 1
  printf 'Hermes gateway key (hidden): '
  read -rs HERMES_API_KEY || exit 1
  printf '\n'
  export HERMES_API_KEY
  HERMES_BASE_URL=http://127.0.0.1:8642 go run .
)
```

Use the base URL without `/v1`. HTTP is restricted to loopback. Use HTTPS for a trusted remote gateway. Optionally set `HERMES_MODEL` to override the default `hermes-agent` model name. Set `PORT` to change the native port. The gateway health check shows reachability. Send a message to verify auth and model access.

The server uses the Hermes Runs API for streaming, tool progress, questions, and approvals. Older gateways without that endpoint fall back to text-only chat completions. Edit files and connect integrations on the external gateway itself.

## Development

- Run `make verify-live` with Docker to test two real gateways in a disposable network-disabled container. The test checks profile and document separation, adding a skill, routine persistence, restart, saved keys, subscription activation, logout, and deletion with synthetic credentials. It then starts both containers with a scripted model and tries to cross the [agent boundaries](../SECURITY.md#agent-boundaries) from inside an agent's commands. It never mounts your data volume or publishes a port.
- Use `make preflight` to check tracked and staged files. See the [release checklist](release.md) before publishing.
- [Shared UI development](shared-ui.md) covers the workspace shell, navigation, avatar, integration icons, and theme used by the web and desktop apps.
- Run `make verify` after setup for Go checks, web tests, the optional tool tests, a production web build, and an HTTP replay smoke test. The smoke test requires Python 3.
- For hot reload, leave the native server running on its default port, then run `npm --prefix apps/web run dev` in another terminal. Use the loopback URL printed by Vite.
- To regenerate the README screenshots in `docs/images/`, which must not show a logo without a recorded license, install `playwright-core` in a temporary directory as described in [stream rehearsal](streaming.md), build a `--public-repo OWNER/REPO` export in a temporary directory, and run `NODE_PATH="$rehearsal_tools/node_modules" node scripts/readme_screenshots.cjs --app-root <extracted-export> --out docs/images`.
- [Apps and channels](../integrations/README.md) explains how apps and channels connect.
- Read [the local trust model](../SECURITY.md) before using live credentials.
