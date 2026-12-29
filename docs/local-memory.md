# Local memory for Community agents

This page is about Local mode. For Live, see [long-term memory](long-term-memory.md).

Start Docker Desktop or a local Docker Engine with Compose. Use a recent Compose release with support for `!reset`. Allow at least four CPU cores, 8 GB of Docker memory and space for the images plus about 2.3 GB of model weights. The first build uses curl, OpenSSL, tar, patch and an internet connection.

| Command | What it starts |
| --- | --- |
| `make local-mac` | On a Mac with Ollama running, use the Mac's GPU for local inference. |
| `make local` | Run Ollama inside Docker on CPU. First replies can take minutes. |
| `make stop-local` | Stop the local stack and keep the volumes. |

The command opens the workspace in your browser, signed in. `make open workspace=local` opens it again. Later visits to [the local workspace](http://127.0.0.1:3211) in that browser need no link. Wait for Hermes to connect. Each agent starts with Llama 3.2 3B and needs no account or API key. Both commands share the same Local profiles. Replay and Live use different storage and a different port.

**Built with Llama.** Ollama downloads Llama 3.2 3B from its own library. Meta’s [Llama 3.2 Community License](https://github.com/meta-llama/llama-models/blob/main/models/llama3_2/LICENSE) and [use policy](https://github.com/meta-llama/llama-models/blob/main/models/llama3_2/USE_POLICY.md) apply to it, not the Community license.

## Try it

1. In Chat, write “My favorite breakfast is scrambled eggs with spinach.”
2. After the reply, open **Memories**. The fact appears under **What Atlas learned**, with your agent's name, once the worker has processed the message. This can take longer on CPU.
3. Start a new chat and ask “What is my favorite breakfast?” Check that it recalls spinach. Another agent starts with a separate memory.
4. Use **Forget this memory** to remove one fact, or **Forget everything** at the end of the list to reset that agent’s Honcho workspace. The notebook, existing chats, Hermes logs and session history are separate. Start a new chat after clearing.

For an automated check with Python 3, run `make verify-local` against the running Local workspace. It needs one available agent slot. It creates a temporary agent, tests learning, recall and reset, then removes the agent.

## What gets saved

After a completed interactive turn, the app sends the original user message (up to 24,000 characters) to the local Honcho service. It skips slash commands, unattended routines, interrupted replies and simple standalone questions. Assistant output, tool results and recalled context are excluded. Pasted content is part of the message. Keep secrets out of chats.

Honcho queues extraction and indexes messages with Nomic Embed Text in Postgres with pgvector. Llama selects sentences by number. Only text from the original message can become a learned fact. The worker can miss facts or select an irrelevant sentence. Memories lists up to 2,000 recent selections. Chat also searches the underlying messages, so information can surface even when it isn't listed. The notebook stays editable. This mode disables the default Hermes web, notebook-writing, session search, task and clarification tools. External integrations requiring internet access won't work.

When Honcho is unreachable, an existing chat can continue with the local model. Missed writes aren't replayed. Resetting memory or removing an agent queues asynchronous deletion of its sessions and workspace. Reset switches immediately to a new workspace. Keep the worker running to finish deletion.

## Isolation and maintenance

Only the loopback forwarder publishes a port. The desktop, database, Honcho API and worker use an internal Docker network. Containerized Ollama uses the same network. A separate download process only mounts the model volume. The Mac option forwards inference requests to the local Ollama process on port 11434 and checks model IDs at startup. Use a trusted local installation and keep the models unchanged while running. No cloud memory endpoint, credentials, import or sync are involved.

Treat the Docker volumes and the ignored `.local/memory.env` file as sensitive. Keep them together when backing up or moving the installation. The credentials are generated at first start. Data is stored in plaintext. Agents in Local run no commands and have no computer. See [the local trust model](../SECURITY.md).

For service status, run `docker compose --env-file .local/memory.env -f compose.local.yaml ps`. For an offline restart of already built services, run `docker compose --env-file .local/memory.env -f compose.local.yaml up -d --no-build --pull never`. For the Mac variant add `-f compose.local-mac.yaml` immediately before `up` and start native Ollama first.

The [build script](../scripts/local-memory.sh) fetches and verifies [Honcho source](https://github.com/plastic-labs/honcho/tree/bd6163d9e323d41b45742aa56d9bc206e7177611), applies the [worker patch](../integrations/honcho/selection.patch) and adds [local selection](../integrations/honcho/local_selection.py). Honcho has its own [AGPL license](https://github.com/plastic-labs/honcho/blob/bd6163d9e323d41b45742aa56d9bc206e7177611/LICENSE). The build caches both tokenizers for offline use. The schema setup refuses to change incompatible indexes containing embeddings.
