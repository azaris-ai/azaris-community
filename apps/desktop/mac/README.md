# Mac access

The parts of Azaris that let a Cloud agent use this Mac: files, Terminal, Chrome, the screen, Mac apps, Messages and Claude Code. The code that runs agents on this Mac and brings in a Hermes profile is here too. The rest of the desktop app is plain CommonJS in the parent folder.

`../mac-access.cjs` is the only file outside this folder that knows about it. It loads the module only on a Mac, and only when this copy was already connected or the owner accepted the offer in Cloud. Loading it does nothing by itself: no window, helper, socket, file or permission request. `createMacAccess().start()` does the work. `test/entry.test.ts` checks the import, and `../test/no-opt-in.test.cjs` runs the whole app without the opt-in.

## Layout

| Folder | What it holds |
| --- | --- |
| `src/app` | `createMacAccess`, which builds the parts in order and answers the Cloud page |
| `src/access` | Pairing, the tunnel to Cloud, settings, approvals, activity and macOS permissions |
| `src/executors` | The tools an agent can call |
| `src/browser` | Agent Chrome, the owner's own Chrome and the extension's native host |
| `src/code` | Claude Code runs |
| `src/hosting` | Running agents on this Mac. Only official builds have it |
| `src/hermes` | Finding a Hermes on this Mac and moving it to Azaris |
| `src/bridge` | What the Cloud page may ask for |
| `src/windows`, `src/renderer`, `src/preload` | The module's own windows, their pages and both preloads |
| `src/shared` | Types the pages share, and the page engine `apps/chrome-extension` also uses |
| `src/telemetry` | Crash reports. Nothing is sent unless the build was given a report address |
| `native/azaris-helper` | The Swift helper for the screen, Calendar, Reminders, Contacts and Messages |
| `resources` | The icon in the permission guide |
| `scripts` | The build |

## Build and check

From the repository root, on a Mac with Xcode's command-line tools:

```sh
npm --prefix apps/desktop ci
make check-mac
```

That type-checks, lints, tests, compiles the helper, builds the module and compares its npm packages with the reviewed list in `scripts/mac_bundle.json`. To build only, run these in `apps/desktop`:

```sh
node mac/scripts/build.mjs         # dist/mac
node mac/scripts/build-helper.mjs  # dist/mac-helper/azaris-helper
```

`npm run prepare-app` runs both. After changing a package, follow [the notices steps](../../../docs/third-party-review.md#mac-app-inputs).

An official release is prepared with `node prepare.mjs --official`. That also builds the hosting service on Apple silicon and puts the crash report address from `AZARIS_REPORTS_DSN` into the module. Other builds ignore the variable and have no address.

## Rules

- Only the main process decides what is on. Pages and agents ask, and settings, approvals and permissions answer.
- A new owner starts with every switch off. Someone whose Mac was already paired keeps their settings.
- Names that another program depends on come from `../identity.cjs`: the native host, the extension ID and the data folder. Pass them in. Don't write them here.
- `src/access/origins.ts` holds every Cloud address. A tunnel address from the server is used only if it is on that list.
- Tests that compare with the hosting service's Go source skip when `services/azarisd` isn't in the checkout.
