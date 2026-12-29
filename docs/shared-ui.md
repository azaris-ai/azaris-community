# Shared UI development

Community owns the React package in `packages/ui`. The web app links it locally, and Desktop and Docker build from the same sources. Run `make setup` from this checkout to get started. You do not need an npm publishing account or access to another repository.

- Import the avatar from `@azaris/ui/agent-face` and the integration icon from `@azaris/ui/provider-icon`. Keep account data, provider lookups and routing in the app. Pass display values to the components.
- Use `@azaris/ui/workspace-switcher` for workspace choices. The package also exports `workspace-shell` and `workspace-nav` for other apps. The frame around the pages and the bottom of the sidebar live in `apps/web/src/frame`, and Community's own controls in `apps/web/src/ui`. Keep routes, permissions and runtime start commands in the app. The shared controls take icons and callbacks from their host.
- Import `@azaris/ui/workspace-switcher.css` once with the theme.
- Edit shared colors, motion and reduced-motion rules in `packages/ui/theme.css`. The web app imports `@azaris/ui/theme.css` once. Keep app-specific styles in the web app.
- Use `@azaris/ui/agent-transfer` for the versioned profile format. Both apps validate the same fields and use the same avatar palette. File selection, consent and requests stay in each app.
- Put component tests under `apps/web/src`. Keep the package free of credentials, network calls, app imports and install scripts.

## Shared screens

The sidebar, the bar over a page, the phone's lists, the chat, Speak, Integrations, Ways to talk, Settings, Files, Documents, Routines, Memories, Review, Updates, Logs, Terminal, Activity and the steps of the first setup are the same code in Community and in Azaris Cloud. It lives in `apps/web/shared` and is styled with Tailwind, which applies only inside an element with the class `tw`.

- Shared files import what differs between the two apps as `@/…`. A file under `apps/web/src/host` answers such an import and wins over a file of the same name in `apps/web/shared`. Keep these files small.
- Each screen in `apps/web/src/screens` gives the shared one this app's data and sends what the owner does to this app's server. The chat's is `conversation/Conversation.tsx`, and Speak is the same chat inside `conversation/Cockpit.tsx`.
- Integrations and Ways to talk are one shared screen, `integrations-screen.tsx`: it takes a list of tiles, each with its card. An app's card is built from `card-parts.tsx`. What a channel's card says differently in the two apps is in `channel-words.tsx`.
- Settings are built from panels in `shared/app/app/settings`, and an agent's in `settings/agent` there. `settings-frame.tsx` takes the list of sections, so an app adds its own beside the shared ones. A panel gets what it shows and what its buttons do. An app that has more to offer in one, such as a voice for phone calls or more storage, passes it as children.
- The steps of the first setup are in `shared/app/_components/onboarding`. Each takes what it shows and what its buttons do, and none knows how many there are: an app puts its own steps before, between and after them. Community's order is in `screens/onboarding/firstRun.ts`. Run `AZARIS_MOCK=fresh npx vite` in `apps/web` to see them with sample data.
- What both apps do the same way belongs in `apps/web/shared`, with its test beside it. What only one app has goes through a prop or a host file.
- Panes that sit side by side size themselves by their page with container queries (`@container`, `@2xl:`), not by the window: the sidebars leave a page much less room. Some browsers keep a fixed box inside its container, so dialogs inside one are portalled to `document.body` in an element with the class `tw`. The shared dialog and menu do that themselves inside `<OverlaysOnBody.Provider value>` from `ui/overlay-host.tsx`.
- A screen folder that uses Tailwind classes itself needs an `@source` line in `apps/web/src/tailwind.css`.

## Ship an update

1. Update the package and its tests. Increment the version in `packages/ui/package.json` for any package change. Use a patch for fixes, a minor for new features and a major for breaking changes.
2. Run `npm --prefix apps/web install --package-lock-only --ignore-scripts` and include the lockfile change.
3. Run `make verify`. CI also checks the version against the previous commit or pull request base. For a local comparison run `node scripts/check-ui.mjs <full-base-commit-sha>`.
4. Commit the changes together. Downstream apps can review and pin that commit independently. A Community merge never deploys another app.

Adding an export also requires updating the package check and the Docker and Desktop source lists. Coordinate that contract change with consumers before merging.
