// Service worker: native link to the Azaris app + the tab-group browser host.
// All chrome.* listeners are registered synchronously at startup (MV3 rule).

import { ChromeTabHost } from "./chromeHost";
import { NativeConnection } from "./connection";
import { RawCdp } from "./rawCdp";
import { Router } from "./router";

const RECONNECT_ALARM = "azaris-reconnect";

const host = new ChromeTabHost(chrome);
host.install();

const router = new Router({ host, post: (m) => void conn.post(m) });
// Agents on this Mac driving this Chrome over CDP ("Your Chrome").
const raw = new RawCdp(chrome, host, (m) => void conn.post(m));
raw.install();
host.setRawHolder((tabId) => raw.holds(tabId));
const conn = new NativeConnection(
  chrome,
  (msg) => {
    if ((msg as { type?: unknown } | null)?.type === "raw") void raw.handle(msg as Record<string, unknown>);
    else void router.handle(msg);
  },
  {
    onStatus: (s) => {
      void chrome.action.setBadgeText({ text: s.connected ? "" : "off" }).catch(() => {});
      void chrome.action.setBadgeBackgroundColor({ color: "#8a8a8a" }).catch(() => {});
    },
  },
);

chrome.alarms.onAlarm.addListener((a) => {
  if (a.name === RECONNECT_ALARM) conn.ensure();
});
chrome.runtime.onStartup.addListener(() => conn.ensure());
chrome.runtime.onInstalled.addListener(() => conn.ensure());

export interface StatusResponse {
  connected: boolean;
  lastError: string | null;
  superseded: boolean;
  controlling: number;
  stopped: number;
  cancelled: boolean;
}

chrome.runtime.onMessage.addListener((msg: unknown, _sender, sendResponse) => {
  const type = (msg as { type?: string } | null)?.type;
  if (type === "status") {
    const s = conn.status();
    const r: StatusResponse = { ...s, controlling: host.attachedCount() + raw.count(), stopped: host.stoppedCount(), cancelled: host.isCancelled() };
    sendResponse(r);
    return false;
  }
  if (type === "reset_stopped") {
    host.clearStopped();
    sendResponse({ ok: true });
    return false;
  }
  if (type === "reconnect") {
    conn.connect();
    sendResponse({ ok: true });
    return false;
  }
  return false;
});

void chrome.alarms.create(RECONNECT_ALARM, { periodInMinutes: 1 });
conn.ensure();
