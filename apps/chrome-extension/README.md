# Azaris for Chrome

This extension lets your agent use your own signed-in Chrome. It talks only to the Azaris app on the same Mac, over Chrome's native messaging. It never uses the network itself.

- The agent works only in tabs in the "Azaris" tab group. The first `local_browser_open` call creates the group.
- It attaches Chrome's debugger to a tab when a call needs it and lets go after five idle minutes. Chrome shows its own "started debugging this browser" bar for as long as it is attached.
- If you press Cancel on that bar, the running call is denied. Later calls on that tab are denied too, until you close the tab or press "Let Azaris use them again" in the extension's popup. For agents that run on this Mac, Cancel stops every tab.
- The code that reads and operates pages is shared with the Mac app, in `apps/desktop/mac/src/shared/browser`.
- The only script it runs in a page is a fixed one that sets a `<select>`. Agents can't run their own scripts through it or read cookies.

## Two builds

| | Preview | Official |
| --- | --- | --- |
| Command | `npm run build` | `npm run build-official` |
| Output | `dist/preview` | `dist/official` |
| Works with | A copy of Azaris built from source | The released Mac app |
| ID | Fixed by the public key in `preview-id.pub` | Given by the Chrome Web Store |

Each Azaris app accepts one extension ID, under its own native-host name. Both are in `apps/desktop/identity.cjs`.

## Load it

```sh
npm ci
npm run build
```

1. Open `chrome://extensions` and turn on Developer mode.
2. Click Load unpacked and pick `apps/chrome-extension/dist/preview`.
3. Turn on Chrome in Azaris. That installs the native-host file for the browsers it finds. The popup then says "Connected to Azaris".

`npm run watch` rebuilds on every change. Reload the extension afterwards.

## Test it

`npm run typecheck`, `npm run lint` and `npm test`. The tests use a stand-in for Chrome.

`apps/desktop/mac/test/browser/e2e.extension.test.ts` runs the real extension and native host in a headless Chrome for Testing. It skips if that browser or `dist/preview` is missing. The Google Chrome app itself can't be used, because it ignores the switch that loads an extension.

## Permissions

`debugger`, `tabGroups`, `nativeMessaging`, `storage` and `alarms`. It asks for no website access, since it reaches pages only through the debugger. `alarms` wakes it once a minute to look for the app when the app wasn't running.
