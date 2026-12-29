// The live view of a Chrome with a DevTools address (hostChrome.ts):
// liveSession.ts over a connection of its own.
import { CdpConnection } from "./cdpSocket";
import { isYourChrome, pathPrefix } from "./extensionCdp";
import { SHOT_MS, type ChromeToShow } from "./liveSession";

export * from "./liveSession";

export interface ChromeEndpoint {
  /** Agent Chrome's browser-level DevTools URL, launching it if needed. */
  endpoint(): Promise<string>;
}

export const atEndpoint = (chrome: ChromeEndpoint): ChromeToShow => ({
  async open() {
    const url = await chrome.endpoint();
    const conn = await CdpConnection.connect(url);
    const yours = isYourChrome(url);
    return {
      conn,
      yours,
      async recent() {
        try {
          const r = await fetch(`http://127.0.0.1:${new URL(url).port}${pathPrefix(url)}/json/list`, { signal: AbortSignal.timeout(2000) });
          const list = (await r.json()) as { id?: unknown; type?: unknown }[];
          return Array.isArray(list) ? list.filter((t) => t.type === "page" && typeof t.id === "string").map((t) => t.id as string) : [];
        } catch {
          return [];
        }
      },
      ...(yours
        ? {
            reload: (targetId: string) =>
              conn.send("Azaris.reloadTab", { targetId }, undefined, SHOT_MS).then(
                () => true,
                () => false,
              ),
          }
        : {}),
    };
  },
});
