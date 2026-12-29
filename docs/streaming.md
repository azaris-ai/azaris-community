# Stream rehearsal

## Automated check before going on air

Use a fresh checkout and run the commands from its root. This check starts a temporary Replay server on a free loopback port and opens two isolated headless Chromium profiles. It leaves existing workspaces, Docker projects and browser histories alone.

Set up once in a macOS or Linux terminal with Node 22+, a local Go toolchain matching `services/local/go.mod` and Chromium's system libraries. Setup may download dependencies and the headless browser. The Playwright package stays in a temporary directory outside the checkout.

```sh
npm --prefix apps/web ci
make web
rehearsal_tools=$(mktemp -d)
npm install --prefix "$rehearsal_tools" --no-audit --no-fund --ignore-scripts playwright-core@1.58.2
"$rehearsal_tools/node_modules/.bin/playwright-core" install --only-shell chromium
```

In the same terminal, run the offline check. Rebuild with `make web` after UI edits.

```sh
NODE_PATH="$rehearsal_tools/node_modules" node scripts/stream_rehearsal.cjs
```

The check exercises two agents, a page reload during a question, a queued reply, cancellation, simulated errors, a skill, a routine and its result in Updates, and the read-only Gmail search. It confirms chats persist on reload and appear in a second browser profile, because Replay keeps them on its server and has no sign-in. It then deletes one chat and checks that the other agent's chat is still there.

The script blocks off-origin browser requests and WebSockets. It fails on attempted connections, uncaught browser errors or a missed rehearsal step. Append `--debug` only off camera for details that may include local paths. Check screen capture, notifications and the desktop welcome screen separately.

## Check the frame around agent-made pages

Run this after a change to `pageLock.js`, `pageDocument.ts` or `Page.tsx` in `apps/web/src/screens/conversation`, to `apps/web/public/page-frame.html` or to `services/local/page_frame.go`, and when a new Chrome comes out. It builds the server and the part of the app that shows pages, opens hostile pages in it and fails if one connects to another server, looks up a name or opens a tab. It also checks that a harmless page still works. It needs the full browser: replace `--only-shell` with `--no-shell` in the setup above.

```sh
NODE_PATH="$rehearsal_tools/node_modules" node scripts/page_sandbox.cjs
```

Add `firefox` or `webkit` to try those after installing them the same way. They don't list the names they look up, so only connections and tabs count there.

## Manual walkthrough

1. Use a dedicated OS account and a clean browser profile. Open only the Community checkout. Silence notifications and check the windows in your capture.
2. On desktop, choose **Help → Open Offline Demo**. To use a browser instead, run `make replay` from the repository root and open [the local workspace](http://127.0.0.1:3210). The Make command stops the managed Live project. Check for **Replay** before sharing. Click **Replay** in the message box to confirm **Synthetic replay · No AI calls**.
3. Click **+** beside **Agents**, choose **New agent** and give it a fictional name. Click **Replay** in the composer and choose **Summarize meeting notes**, then **Who owns the second item?** Switch to Atlas and back to show separate chats.
4. Send `/ask`, refresh this tab and confirm the question returns. Pick an answer and choose **Send selection**. Send another example and queue a fictional follow-up while the reply is running. Try `/approve` and click **Stop** to cancel the simulated action. Try `/interrupt` and `/error` to rehearse failure states.
5. Open **Files → Skills**, expand **Operations** and select **store-briefing** to show its instructions. In Chat, type `/`, select `/store-briefing` and send it. The fictional store reports five orders and $272 in gross sales.
6. Open **Routine**, type `/store-briefing` and press Enter. Replay always drafts a weekday routine at 8:00. Click **Create routine**. Click **Edit** and rename it **Morning sales**, then click **Run now**. **Open run** shows the run as a chat. Show the result under **Updates** above the chat search. Return to **Routine**, pause the routine and delete it.
7. Edit sample memory under **Files**. The scripted replies stay the same. **Integrations** shows the apps without connecting them. Search for Gmail or Telegram to demonstrate. Don't open provider links on stream. They may show a signed-in account.

Keep Live setup, provider dashboards, device codes and authorization links off camera. Close those windows before sharing your screen.

Replay uses fictional notes and makes no provider calls. Anything you type may appear on screen and stays on the server until it stops. Never paste real names, keys or customer data.

## Reset the demo

To remove one chat, right-click it in the list and choose **Delete**. Other chats and agents stay.

Quit the desktop app, or run `make stop` for the browser demo (this also stops Live), to reset chats, sample files, additional agents, skills and routines. Clear site data in the dedicated demo browser profile to remove saved display preferences. Reopen the workspace with `make replay` for a clean start. See the [local trust model](../SECURITY.md).
