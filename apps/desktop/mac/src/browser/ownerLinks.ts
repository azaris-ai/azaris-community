// Which browser a link from Azaris opens in, kept free of Electron so
// it can be tested (ownerBrowser.ts opens it).
//
// shell.openExternal gives a link to the default browser through
// LaunchServices, which delivers it to whichever copy of that app is running.
// Agent Chrome is Google Chrome itself on a profile folder of its own, and on
// a Mac that runs agents it's often the only Chrome up: the owner's
// ChatGPT sign-in, an app's OAuth page, Azaris's own Google sign-in and the
// Web Store's Add to Chrome opened beside the agents' tabs, in a Chrome under
// remote control that bot checks refuse, and the owner's logins went into
// the agents' profile. So while an Agent Chrome runs, a link for Google
// Chrome starts a new Chrome on the default profile folder instead: Chrome
// allows one copy per folder, so the new one hands the link to the owner's
// own Chrome and quits, or, with none running, becomes it. Verified on macOS
// 26 with Chrome for Testing: `open -a` landed in the Agent Chrome copy,
// `open -n -a … --args <url>` in the owner's, running or not.

import { readdirSync } from "node:fs";
import path from "node:path";
import { AGENT_BROWSERS_DIR } from "./agentChromes";
import { AGENT_CHROME_DIR, isChromeRunning } from "./profileCopy";

/** Where the agents of the workspace on this computer keep theirs (localFolder in mac-access.cjs). */
export const LOCAL_AGENTS_DIR = "local-agents";

export const CHROME_APP = "Google Chrome.app";

/** Whether an Agent Chrome runs: Cloud's or the local agents', or any agent's own (agentChromes.ts), each on <dir>/agent-chrome. */
export function agentChromeRunning(userDataDir: string, running: (dir: string) => boolean = isChromeRunning): boolean {
  const dirs = [path.join(userDataDir, AGENT_CHROME_DIR), path.join(userDataDir, LOCAL_AGENTS_DIR, AGENT_CHROME_DIR)];
  try {
    for (const name of readdirSync(path.join(userDataDir, AGENT_BROWSERS_DIR))) dirs.push(path.join(userDataDir, AGENT_BROWSERS_DIR, name, AGENT_CHROME_DIR));
  } catch {
    // No agent has had a Chrome of its own yet.
  }
  return dirs.some((d) => running(d));
}

/** The Google Chrome app a link would open in, from the app LaunchServices picks for it (the default browser), or null when that isn't Chrome. */
export function chromeAppFor(defaultApp: string | null | undefined): string | null {
  return defaultApp && path.basename(defaultApp) === CHROME_APP ? defaultApp : null;
}

/**
 * The `open` arguments that start a new Chrome on the owner's profile folder
 * with `url`, or null when LaunchServices can't reach Agent Chrome: none
 * runs, the link is for another browser, or it isn't a web link.
 */
export function ownersChromeLaunch(url: string, chromeApp: string | null, agentChrome: boolean): string[] | null {
  if (!chromeApp || !agentChrome) return null;
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") return null;
  // The href starts with its scheme, so Chrome never reads it as a switch.
  return ["-n", "-a", chromeApp, "--args", u.href];
}
