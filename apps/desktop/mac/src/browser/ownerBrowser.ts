// Opening links in the owner's own browser, never in Agent Chrome (ownerLinks.ts).

import { execFile } from "node:child_process";
import path from "node:path";
import { app, shell } from "electron";
import { findChrome } from "./profileCopy";
import { agentChromeRunning, chromeAppFor, ownersChromeLaunch } from "./ownerLinks";

function open(args: string[]): Promise<boolean> {
  return new Promise((resolve) => execFile("/usr/bin/open", args, (err) => resolve(!err)));
}

async function defaultApp(url: string): Promise<string | null> {
  if (process.platform !== "darwin") return null;
  try {
    return (await app.getApplicationInfoForProtocol(url)).path;
  } catch {
    return null;
  }
}

/** Opens `url` in the owner's default browser. */
export async function openInOwnersBrowser(url: string): Promise<void> {
  const launch = ownersChromeLaunch(url, chromeAppFor(await defaultApp(url)), agentChromeRunning(app.getPath("userData")));
  if (launch && (await open(launch))) return;
  await shell.openExternal(url);
}

/** Opens `url` in the owner's Google Chrome (the Web Store: the extension installs only there), else the default browser. */
export async function openInOwnersChrome(url: string): Promise<void> {
  const bin = process.platform === "darwin" ? findChrome(app.getPath("home")) : null;
  if (bin) {
    // <app>/Contents/MacOS/Google Chrome
    const launch = ownersChromeLaunch(url, path.resolve(bin, "../../.."), agentChromeRunning(app.getPath("userData")));
    if (await open(launch ?? ["-b", "com.google.Chrome", url])) return;
  }
  await shell.openExternal(url);
}
