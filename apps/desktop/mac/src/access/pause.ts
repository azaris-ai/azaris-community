// What the agents that run on this Mac may reach: its Chrome
// (browser/hostChrome.ts) and the web Terminal tab's shell
// (hosting/macShell.ts). Neither goes through the dispatcher, so the pause is
// checked here. It holds whether or not the Mac is connected: those agents
// keep running after a disconnect, and one that ended the pause would hand
// them Chrome back.

import type { AppState } from "./store";

export function hostedAgentsMay(use: "chrome" | "terminal", state: Pick<AppState, "paused" | "settings">): boolean {
  return !state.paused && state.settings[use];
}
