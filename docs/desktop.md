# Azaris for desktop

Open **Azaris** and choose **Get started**. The app sets up Azaris on your computer with Docker, then opens your workspace. On a Mac with Apple silicon, the installed app [brings Docker itself](#docker-on-a-mac), so there is nothing else to install. On an Intel Mac, Windows or Linux, and when you build the app yourself, you need [Docker Desktop](https://www.docker.com/products/docker-desktop/) or another local Docker engine with Compose v2. The first setup downloads several GB and can take a while. The welcome screen shows how long it has run and how many steps are done, and **Cancel** stops it. What is finished is kept for the next try.

A short setup follows:

1. **Name your agent** and pick its color. Already have a Hermes agent somewhere else? Choose **Bring it over** to [bring that agent over](#import-a-hermes-agent).
2. **Which AI do you already pay for?** Sign in to a ChatGPT, Claude or Grok plan, or to more than one, or [use an API key](models.md).
3. **Your agent wakes up.** The app opens by itself, and your agent says hello in its first chat. That first message uses your plan or key.

Three windows then ask where you want to text your agent, which apps it may use, and whether you want a free [Azaris account](workspace.md#your-azaris-account). All can be skipped. You find the same choices later under **Ways to talk**, **Integrations** and **Settings → Account**.

You can leave with **Skip setup** and connect a model later in **Agent settings → AI model**. If you close the app partway through, setup continues where you left off. Provider links open in your default browser. If an integration asks for a return address, paste it into that integration’s original setup form.

The next time you open the app, it goes straight to your workspace if Azaris is still running. Otherwise choose **Get started** again. The app signs its own window in. You can also [use the same workspace in a browser](#use-it-in-a-browser). If the running workspace is older than the app, the app offers to update it and keeps your data. While it updates, the welcome screen shows the progress. If you cancel, or a download fails, the workspace you had keeps running.

If setup can’t start, the welcome screen says why. Where Azaris uses your own Docker: Docker isn’t installed or isn’t running, it has less than 4 GB of memory, or it has no Compose. The memory limit only applies to the first setup. It also names port 3213 if another program uses it. That can be Azaris from a source checkout.

Your agents run commands and keep files on a computer of their own, a second container. If it can’t be set up, Azaris still opens, with commands and files off, and says so. Check your internet connection and free disk space. Then quit Azaris and open it again, and it offers to set the computer up.

Once your workspace is open, the app sets up [long-term memory](long-term-memory.md) in the background. You don't have to wait for it. If it fails, the app tries again the next time you open it.

## The app’s window

The welcome screen, your workspace and Azaris Cloud take turns in one window.

- **Closing the window on a Mac hides it.** Click the Dock icon, or choose **Window → Azaris** (**⌘0**), and it comes back as you left it. On Windows and Linux, closing the window quits the app, also while Cloud is showing, and **Ctrl+Shift+O** brings it forward.
- **Unsaved work is asked about before anything closes.** If you keep editing, the app stays open.
- **Settings** opens with **⌘,** (**Ctrl+,** on Windows or Linux). In Cloud, it opens Cloud’s settings.
- **Notifications** are on. They name the agent, show the start of its message and open that chat. The Dock icon counts unread replies and chats waiting for you, here and in Cloud. macOS asks about them the first time. Turn them off in **Settings → Preferences**.
- **Size and position** are remembered in `window-state.json` in the app’s data folder.
- **Spelling** is checked as you type on a Mac. It stays off on Windows and Linux, where it would download a dictionary.
- If the workspace stops answering, the window says so and tries again every 15 seconds.

## Use it in a browser

Choose **Window → Open in Browser**, or **Open in browser** in the account menu at the bottom of the sidebar. Your default browser opens the same workspace and is signed in. Use the window and the browser side by side: agents, chats and files are the same in both.

From a source checkout, `make open` does the same without the app’s window. It opens whichever workspace is running, also one the app started. If several run, choose with `make open workspace=live`, `app` or `local`. Over SSH, or on a computer without a desktop, it prints the sign-in link instead. `BROWSER=none make open` always only prints it.

The workspace keeps running after you quit the app, so the browser keeps working. The offline demo stops with the app. The updates and Dock count of the app’s window aren’t in the browser, and notifications there have [a switch of their own](workspace.md#workspace-controls).

## Import a Hermes agent

Open **Files → Import .hermes**, or choose **Bring it over** during setup. Azaris shows a command to run where the agent lives. It makes one file of the agent, without keys, sign-ins, chats or logs. Give that file to Azaris. The personality, memories, instructions and skills come over. Personality and memory files replace the ones the agent here has. Skill files that look like they hold a key stay behind, and Azaris lists them. Connect its apps again afterwards. If the file holds other profiles, you can choose one of those instead.

## Offline demo

Choose **Help → Open Offline Demo** to try Azaris without Docker, an account, a network connection or an API key. The demo, called Replay, uses fictional data on port 3214 and opens in a window of its own. Choose **Summarize meeting notes** in the empty chat, then ask who owns the second item. **Try a follow-up question** lets you practice answering the agent. If suggested replies are off, select **Replay** in the composer to see examples.

Choose **Help → Show Third-Party Notices** to find the inventory, the combined Community license in `Azaris-LICENSE.txt`, the trademark policy and separate Honcho notices. Private previews list any missing npm license texts at the top of `npm-licenses.txt`.

## Local models and memory

The desktop app sets up the Live workspace, which uses your own AI plan or API key. To run models and memory on your own hardware, start [Local](local-memory.md) from a source checkout and open it in your browser on port 3211.

In a regular browser, the switcher above **Integrations** in the Agents sidebar shows the startup command and default loopback address for Local, Live and Replay. Run the command only if you need to start the workspace. Live and Replay from a source checkout share port 3210, so starting one stops the other. Save drafts first.

## Azaris Cloud

Community works without a Cloud subscription. A paid Cloud plan can keep hosted agents running while your computer is off. Opening Cloud leaves Local, Live and Replay as they were. Your local agents, chats, files, memory, schedules and provider keys stay separate. Anything you enter in Cloud goes to the hosted service.

1. Choose **Create a Cloud account** on the welcome screen, or **Sign in** below it if you have one. You can also use the **Cloud** menu, or choose **Azaris Cloud** in the menu of servers above **Integrations** in the sidebar. From that menu, someone who isn’t signed in to Cloud first sees what it is, with today’s price and trial. The app reads those from azaris.ai when you open that screen, without a sign-in and without sending anything about your workspace. Start the trial or choose **Sign in**, and **azaris.ai** opens in the app’s window, in place of your workspace. Other links to Cloud in the workspace ask first, once. Check which account you are using before continuing.
2. Enter an email and password in Cloud, or choose Google or Apple. Browser sign-in requires an installed Azaris app, or `make desktop` on a Mac. Sign in with your default browser, check the account on the consent screen and continue to Azaris Community. Confirm the account again in Cloud. Only accept a request you started on this computer. If the handoff expires, start again. It lasts ten minutes, or 15 in the official Mac app.
3. Choose **Plans and billing** to review the hosted offer or manage an existing subscription. Creating an account may take you through onboarding first. Stripe handles checkout. Review the amount, renewal terms and account before confirming. Keep sign-in, account details and billing off stream.
4. Choose **Cloud → Clear Cloud sign-in on this computer** to close Cloud and clear the saved session. This leaves your browser signed in and your subscription active. Manage cancellation through the hosted billing page.

### Switch between Cloud and this computer

The menu above **Integrations**, at the bottom of the sidebar, shows where you are: **This Mac** (**This computer** on Windows and Linux) or **Azaris Cloud**. Open it to switch. It is in the same place in Cloud’s sidebar. Cloud’s sign-in and setup screens have **This computer** beside the logo, and the page you see when Cloud can’t be reached has **Use this computer**.

The menu bar has both too: **Cloud → Open Azaris Cloud** and **Cloud → Use Azaris on This Computer**.

Each side stays as you left it, and its messages still notify you while the other one shows. If you close the window before you’re signed in to Cloud, your workspace is there when you open it again. After you quit, the app opens where you last were.

### What Cloud can do in the app

It works like a browser tab for **azaris.ai**:

- **Microphone.** Cloud can record when you use voice. On a Mac, macOS asks the first time you use voice, in Cloud or in [your own workspace](workspace.md#talk-to-your-agent), never at startup. Change your answer in **System Settings → Privacy & Security → Microphone**.
- **Notifications, copying and full screen** work on Cloud’s own pages.
- **Downloads** ask where to save.
- **Window → Open in Browser** opens the page you’re on in your default browser, with that browser’s own sign-in.
- **Links** to other sites open in your default browser, and email links open in your mail app. Connecting an app such as Gmail or Slack also happens in your browser. If Cloud doesn’t show the connection when you come back, reload the window.
- **Previews** that Cloud opens get their own window, with the same limits. Signing out with **Clear Cloud sign-in on this computer** closes them.
- **Spelling** is checked as you type. macOS uses its built-in checker. On Windows and Linux, Cloud downloads a dictionary from Google the first time.
- **Cloud → Cloud settings…** is available once Cloud is open.

If the site can’t be reached, the window says so and tries again every 15 seconds.

Cloud pages can’t use your files, a shell, the camera, screen recording or your location. They can’t connect to your local workspaces, other programs on this computer or devices on your network. Only Cloud and Stripe’s checkout and billing pages can fill the window. Local workspaces get less: notifications, copying, full screen and the microphone when you talk, for their own address only. Nothing in this section runs until you open Cloud. On a Mac, you can choose to give your agents more, [here](#let-your-agents-use-this-mac) and [in Cloud](#let-cloud-agents-use-this-mac) separately.

If Cloud is unavailable, that doesn’t prevent you from using the local workspaces. If a payment challenge or sign-in method cannot open inside the desktop window, check the subscription status on the same site in your browser before trying again.

## Let your agents use this Mac

On a Mac, the agents in your Live workspace can work with your files, Terminal, screen, Mac apps and Messages. This is **off until you turn it on**. Until then the app loads none of the code for it and asks for no macOS permission.

1. Open your workspace in the app and go to **Settings → Your computer**. In a browser, that page only points you to the app.
2. Choose **Turn on**, then **Turn On** in the window macOS shows.
3. Turn on what you want your agents to use. Every switch starts off, and the app asks before each one. macOS asks separately before giving access to the screen, your contacts and other private things.

| Switch | What agents can do | When they ask you |
| --- | --- | --- |
| **Files** | List, read and search the folders you share, and copy files between your Mac and their own computer. **Look and change** adds saving, moving and trashing. | Before every change, and before a file is saved on your Mac |
| **Websites** | Use Chrome with your sign-ins: a separate Chrome window that starts with a copy of them, or the **Azaris** tab group in your own Chrome | Before clicking or typing, and before opening a page on your Mac or your network |
| **Your screen** | See the screen and use your apps | Before every click and keystroke |
| **Mail and Calendar** | Read Mail, Calendar, Contacts, Notes and Reminders, and add to them | Before writing, sending or adding |
| **Text messages** | Read your texts and send new ones | Before every text, unless you let one agent send without asking |
| **Terminal** | Run a command in your shell, as you | Before every command, which it shows whole |

Questions appear in a window of the app’s own. No answer within two minutes is a no. Where a question offers **Always allow**, it covers one agent and one thing: a folder for file changes and for Terminal, a site, or an app. In Terminal the folder is only where a command starts, and a command there can reach everything you can. Texts, email, the Trash and password fields never offer it. Take it back under **Things you always allow**.

If you don’t want to be asked at all, turn off **Ask before agents act on this Mac** in **Settings → Your computer**. The app confirms that once, in a window of its own. From then on nothing asks: commands, clicks and typing, files, email and texts. Your switches, shared folders and **Pause Agents on This Computer** still apply. Asking comes back on if the app finds a different workspace.

Agents get this only while they work for you in private. A message from anyone else on a [channel](workspace.md#ways-to-talk), or a page shared with others, never reaches your Mac. The app has to be open, but its window can be closed. **This Mac → Pause Agents on This Computer** stops them at once, and **What agents did on this Mac** lists each call.

For websites that need your sign-in, agents use Chrome on your Mac. For the rest they have [a browser of their own](workspace.md#your-agents-browser). They work in your own Chrome only after you add the Azaris extension: choose **Add to Chrome** under **Websites**. They can use only the tabs in the **Azaris** group. If you also let Cloud agents use your Chrome, both work in that one group and can see its tabs. Agents can’t open Azaris itself in either Chrome.

In your own Chrome, Azaris closes a tab an agent opened once it has gone unused for 30 minutes, but keeps the one each agent used last. An agent can have 8 tabs open there, and all agents together 20. Your own tabs stay open, and so does any agent’s tab you click or type in from the live view.

What an agent reads goes to the AI provider you chose for it. The switches here are separate from those for your Cloud agents: turning one on never turns on the other. Read [what this means for your Mac](../SECURITY.md#mac-access) first.

## Let Cloud agents use this Mac

On a Mac, your Cloud agents can work with your files, Terminal, Chrome, screen, Mac apps, Messages and Claude Code. This is **off until you turn it on**. Until then the app loads none of the code for it, asks for no macOS permission, starts nothing in the background and connects to nothing. Turning it on gives nothing to the [agents on this computer](#let-your-agents-use-this-mac), who have switches of their own.

1. Sign in to Azaris Cloud in the app. The offer appears only after the app itself has checked that you’re signed in.
2. Accept the offer in Cloud, then choose **Turn On** in the window macOS shows. Choosing **Cancel** changes nothing.
3. In Cloud’s settings, connect this Mac and confirm the account.
4. Turn on what you want your agents to use. Every switch starts off. macOS asks separately before giving access to the screen, your contacts and other private things.

If you already used the hosted Mac app, the official release installs as its update. Your connection, settings, sign-in and macOS permissions carry over, and the app opens Cloud as before. Closing the window still hides it, so you keep getting messages from your agents.

While it’s on:

- **This Mac** in the menu bar shows whether agents are connected. Use **Pause Agents on This Mac** to stop them, **Recent Activity…** to see what they did and **Settings for This Mac…** to change what they can use.
- Agents ask before they change something, as in the table above. Cloud’s settings have their own **Ask before agents act on this Mac**. Turning it off there works the same way, and changes nothing for the agents on this computer.
- Closing the window hides it, so agents can keep working. Quit the app to stop.
- The app connects to the Azaris Chrome extension if you have it.
- Connecting to a different account turns every switch off again.
- The official app sends Azaris a report if it crashes. The report says what broke and where in the code. It leaves out your files, chats, screenshots, name and the Mac’s name. Previews and builds from source send none.

To take access away, turn the switches off, or disconnect this Mac in Settings.

Running Cloud agents on the Mac itself needs the official release on Apple silicon. Previews, builds from source and Intel Macs leave that out. Windows and Linux have no Mac access.

## Copy one agent to Cloud beta

The import page exists only on Cloud beta. You can export the file in the desktop app, then open the import page in your browser.

1. Open **Files → Copy to Cloud** in Local or Live. The export starts with the agent’s name and color. Replay and external gateways have no export.
2. Choose identity (`SOUL.md`) or instructions (`HERMES.md`) only if you want them in Cloud. Review the text. Remove private information and any instructions you no longer want the agent to follow. Edits in this form affect only the copy.
3. Confirm your review and download `azaris-agent.json`. Save it in a private folder outside synced drives. Anyone with access to the file can read it.
4. Open [the import page](https://beta.azaris.ai/app/import-community) in your browser, sign in and check the destination account and workspace. Use only a file you exported yourself. Choose the file, review the fields again and confirm creation. Your Cloud plan’s agent limit applies. If the name is taken, choose a new one.
5. Check the new agent in Cloud and delete the plaintext export when you’re finished. If creation was interrupted, check the agent list before retrying.

The local agent stays in place. There is no ongoing sync. Chats, the memory notebook, learned facts, API keys, sign-ins, connected apps, documents, skills and schedules stay out of the file. Personal details typed into the selected text are included. Each section can hold up to 64 KiB and the JSON file can be up to 128 KiB.

## Docker on a Mac

If your Mac has no working Docker when you first choose **Get started**, the app starts a small Linux system of its own and runs Azaris in that. This needs macOS 13 or later, Apple silicon and the installed app. A Docker that already works is used instead, and a workspace always stays where it was set up.

- **It downloads about 320 MB more** the first time.
- **It uses 4 to 8 GB of memory at most**, a third of what your Mac has. **Azaris → Stop Azaris on This Computer…** gives it back.
- **It keeps running when you quit the app,** so routines and channels go on. After you restart your Mac, open Azaris and choose **Start Azaris**.
- **It can’t see your Mac’s files.** No folder is shared with it, and only Azaris’ own two ports reach your Mac.
- **Your data is in `~/Library/Application Support/Azaris/vm`.** To back it up, stop Azaris, quit the app and copy that folder. The copy includes the key that opens your saved keys, so keep it somewhere safe. Deleting the folder deletes your agents, chats and files.

## Customize navigation

Right-click a desktop page tab to move it to **More**. Right-click a page inside **More** to put it back on the top bar. Chat always stays visible. These choices are saved on the server and follow you to every browser. Use the left and right arrows to move between tabs, the up and down arrows to move through menus, and Escape to close a menu.

## Workspaces and data

The desktop app connects to an existing Live workspace on port 3212 or 3210 first. The server retains your agents, chats, settings, documents and memory. Display preferences, such as the sidebar layout and notifications, belong to the app or the browser. The offline demo has its own.

If no workspace is running, **Get started** builds a **separate desktop Docker project**. To use an existing source checkout’s data, start that checkout before opening the app.

- **Live** uses `azaris-community-desktop-live`. It reserves loopback port 3213 for the optional WhatsApp webhook. Review [connections](../integrations/README.md) and the [local trust model](../SECURITY.md) before adding credentials. Settings, chats and memory are in the volume `azaris-community-desktop-live_azaris-live-data`, and files your agents make are in `azaris-community-desktop-live_azaris-live-computer`. Saved keys are [encrypted](../SECURITY.md#live-data) with one in `azaris-community-desktop-live_azaris-live-key`. [Back up all three](hermes.md#back-up-upgrade-and-go-back), the last one in a different place.
- **Azaris keeps running after you quit**, including routines and connected channels. **Azaris → Stop Azaris on This Computer…** stops the desktop project and keeps its data. A workspace started from a checkout must be stopped from that checkout.
- **The offline demo** stops when you quit the app. Closing its window leaves it running until then. Sample profiles and chats reset on quit. Preferences remain on disk. For streaming, use a dedicated OS account and only open the demo.

## Build from a Git checkout

Install Git, Python 3.10 or later, Go 1.25 or later, Node.js 22.13 or later, npm and Make. The desktop build selects Go 1.26.10 and can download that toolchain on first use. Use a native build host for the target operating system and CPU architecture. macOS builds use `iconutil`.

```sh
make desktop
```

This builds and opens the app without an installer. Run it again after each change or `git pull`. If your workspace was built from older code, the app offers to update it, and your data stays. The first run downloads the dependencies, and later runs reuse them. Quit any open copy of Azaris first, including an installed one. They share the same data.

Azaris Cloud opens **azaris.ai**, and no setting, environment variable or argument changes that. On a Mac, sign-in with Google or Apple works from source too: `make desktop` runs a copy of Electron that macOS can hand the browser’s link to. macOS asks for permissions, such as the microphone, once for that copy. On Windows and Linux, browser sign-in needs an installed app, so use an email and password.

Quit the development app before running `make verify-desktop` or `make desktop-package`. The smoke test needs port 3214 free. It starts the bundled server, checks that a second copy cannot take the same port, sends a fictional chat and verifies shutdown. Packaging writes to `apps/desktop/dist/release/` and does not publish anything.

Development installers have `-preview` in their names. Mac previews use an ad hoc signature by default. The [release checklist](release.md#desktop-installers) describes the separate Developer ID preview and release commands.

## Desktop updates

Preview builds never check for updates. Replace the app manually when you receive a newer preview. Save open drafts and quit first. Keep your workspace volumes and desktop profile.

For an official Mac release, move the app into Applications. The app can’t update itself from anywhere else. If it opens in Cloud, it offers to move itself. Choose **Azaris → Check for Updates…** to check manually. Turn off **Check for Updates Automatically** in the same menu to disable background checks. With automatic checks enabled, opening your workspace or Cloud starts a check after a minute and then every 30 minutes while it is open. Coming back to the app after ten minutes away also checks. Opening the offline demo alone keeps the demo offline.

To try changes soon after they are merged, turn on **Settings → App updates → Nightly updates**, or **Azaris → Get Nightly Updates** in the menu bar. The app then checks every 5 minutes. While it is on, the Dock icon is dark, the window title says **(Nightly)** and a **Nightly** label with the version sits above your account. Finder, and the Dock while Azaris is closed, still show the regular icon, because both are the same app. Nightly builds are signed like any other, but few people have tried them, so some may break things. When you turn it off, you keep the version you have until a regular update is newer. An update that finished downloading before you switched still installs when you quit.

An available update downloads in the background and nothing interrupts you. When it is ready, a notification and a blue **Update Available** button above your account say so. **Settings → App updates** gives its version. Click either to restart into it, or carry on and it installs the next time you quit. If a workspace or Cloud asks about unsaved edits, choosing **Keep editing** cancels the restart. Other pages may already have closed. They open again when you go back to them. The app won’t restart during a Cloud checkout or sign-in. With Mac access on, it can also restart by itself when you’re away and no agent is working, and it comes back without opening a window if none was showing. Updating the app leaves existing Docker services and agent data in place. Windows and Linux use manual installer updates.
