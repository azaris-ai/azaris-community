# Azaris Community

Rules for coding agents working in this repository. The person you work for can override a default here, except those under **Never**.

Azaris runs AI agents on a person's own computer. One Go server serves a React app, keeps chats and keys, and runs a Hermes gateway for each agent. The [developer guide](README.md#developer-guide) has setup, modes and a folder map.

## What matters most

1. **The owner stays in control.** Agents ask before they act, and never see the keys of a connected app. Don't weaken an approval, a sandbox or a sign-in check to make something work.
2. **Private by default.** Chats and keys stay on the owner's computer. New network requests, logging or data collection need a maintainer's yes first.
3. **Shared with Azaris Cloud.** Most screens run in both apps, so a change in `apps/web/shared` reaches Cloud customers too.
4. **Simple.** Fix the cause with the smallest change that works. A better default beats a new setting.

## Before you write code

- Read [CONTRIBUTING.md](CONTRIBUTING.md). Features need an issue a maintainer has agreed to. If there is none, tell the person and offer to draft the issue instead.
- Search open issues and pull requests for the same problem.
- See the bug happen before you fix it.
- For sign-in, approvals, keys, the agents' computer or Mac access, read [SECURITY.md](SECURITY.md) first.

## Where code goes

- A screen both apps use goes in `apps/web/shared`, with its test beside it. What only Community has goes in `apps/web/src`. Shared code gets app differences through a prop or a file in `apps/web/src/host`. [Shared UI](docs/shared-ui.md) explains the split.
- Any change in `packages/ui` needs a new version there and a refreshed web lockfile. CI checks this.
- Look for other copies of the bug. Check each place the change reaches: browser and desktop app, wide and phone width, light and dark, Replay and Live.
- Follow the code around you. Avoid new dependencies. If one is needed, explain why in the pull request and update [the notices](THIRD_PARTY_NOTICES.md) with `python3 -B scripts/third_party.py --write`.
- Text in the app is short and plain. Say what happens and what to do next.

## Check your work

Run the part you changed while you work, and everything once before you open a pull request.

| Changed | Run |
| --- | --- |
| `services/local` | `go vet ./... && go test ./...` in that folder |
| `apps/web`, `packages/ui` | `npm test` and `npm run build` in `apps/web` |
| `apps/desktop` | `npm test` there, and `make check-mac` on a Mac for `mac/` |
| `apps/chrome-extension` | `npm run check` there |
| `integrations`, or how agents run | `make verify-live`, which needs Docker |
| Anything | `make verify`, then `make preflight` |

- Add a test when a real regression could slip through. Extend an existing test file where you can. Don't change or delete a test just to make it pass.
- For a visible change, open the app and use it. `npm --prefix apps/web run dev:mock` shows the screens with sample data and no server.
- Report only what you ran and saw. If you couldn't check something, say so.

## Never

- Post the contributor agreement for somebody. Each author must read it and post it from their own account. Tell the person it is needed and stop there.
- Commit keys, personal data, real chats or customer names. Use made-up data in tests and screenshots.
- Read, change or delete the data of a workspace the person really uses. That includes Docker volumes and the desktop app's settings folder. `make live` and `make stop` act on the real Live workspace, so ask first.
- Open a public issue or pull request that describes a vulnerability. Follow [SECURITY.md](SECURITY.md#report-a-vulnerability).
- Change the text of the contributor agreement, the license, or release and signing workflows unless a maintainer asked for it.
- Weaken a check so that it passes.

## Pull requests

- Open one, or comment on GitHub, only when the person asked for it.
- One problem per pull request. Leave out unrelated cleanup and formatting.
- Fill in every section of the [template](.github/pull_request_template.md), including which AI tool and model you are. `gh pr create --body` skips the template, so copy its headings.
- Give it a plain title that says what changed for the user, such as `Chat: keep the draft when you switch agents`.
- Every UI change needs before and after screenshots, taken from the running app with made-up data. Upload them to the pull request. If you can't, give the person the files and say they still need adding. Don't commit them, or your plans and notes.
- Check review comments against the code. Fix the real ones and give a reason for the others.

## Documentation

Correct a guide your change makes wrong, in the same pull request. Most changes need no new document. Comment only on what the code can't show.
