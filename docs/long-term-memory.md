# Long-term memory in Live

Your agents learn from your chats and remember what lasts: preferences, constraints, decisions. You find it under **Memories → What your agents know**. This page is about Live. [Local mode](local-memory.md) has its own memory for each agent.

## How it works

- **What is read.** Your private chats with your agents, in the app and on channels where you write to an agent alone. About ten minutes after you talk, the finished turns are read together. Routines, slash commands, group chats, other people's messages and interrupted replies are never read.
- **Who reads it.** The provider of the agent you talked to, with your plan or key. On ChatGPT and OpenAI that is GPT-6 Luna, on Claude Haiku 5.5, and elsewhere the agent's own model. It counts toward your plan like a short message.
- **Who knows it.** What is about you is shared with all your agents. What you tell one agent about itself, such as “call me Captain”, stays with that agent. **Memories** says which is which.
- **Clean-up.** About once a night, after an hour without a message from you, one of your agents looks through the list for repeats, facts a later one replaced and dates that have passed. It can only remove lines, not write or change them. It takes one answer from that agent’s provider, roughly 15,000 tokens on a long list, and only when at least ten new things were learned. What a single agent was told about itself is looked through by that agent.
- **How it is used.** An agent knows up to 30 lines all the time. Of more, it gets the ones that fit your message. It can also search, save and forget on its own. Search works across languages.

The notebook on the same page is separate: short notes an agent writes itself.

## Your controls

- **Learn from my chats** is on at first. Off, nothing new is learned and agents don't use what is there. Nothing is deleted, and the clean-up stops too.
- **Forget this memory** removes one line for every agent.
- **Forget everything** removes all of it. Notes and chats stay.
- Deleting a chat removes the copy the memory service had. What was learned from it stays until you forget it.
- Deleting an agent removes what only that agent knew.

## What runs

Two containers beside `live`: `memory` with [Honcho](https://github.com/plastic-labs/honcho) and a search model, and `memory-db` with Postgres. Neither has a published port or a way to the internet. Honcho asks the app for each answer it needs, and the app passes that to the agent's provider. Search runs on your computer.

They take about 600 MB of memory, and 1.3 GB while something is searched. They need about 2 GB of disk space. They are set up after Azaris opens, and Azaris works without them. If that fails, the next start tries again. Chats from the meantime wait for up to 14 days.

Everything is in the `azaris-community-live_azaris-live-memory` volume, not encrypted. See [backups](hermes.md#back-up-upgrade-and-go-back) and the [trust model](../SECURITY.md#long-term-memory).

Honcho's own summaries and its nightly clean-up are off. Its clean-up takes dozens of answers a night, so Azaris has a smaller one, described above. Until that has run, two lines can disagree. Agents go by the later one.

## Source

Honcho runs as published, at revision `bd6163d9e323d41b45742aa56d9bc206e7177611`, under the AGPLv3. [`Dockerfile.memory`](../Dockerfile.memory) downloads it and checks the archive. The license is in the image at `/app/LICENSE`. The search model is [gte-multilingual-base](https://huggingface.co/onnx-community/gte-multilingual-base) (Apache 2.0).
