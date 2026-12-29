// What an agent may say to a Chrome over raw CDP (the agents this Mac hosts:
// browser/cdpGuard.ts, and again in the extension's rawCdp.ts). Raw CDP
// can read any file Chrome can, write downloads anywhere and take every
// site's cookies, so only the domains that drive a page are let through, and
// in those only addresses on the web and files in the staging folder. Checked
// against what Hermes's browser_exec and agent-browser send.

import { AZARIS_PAGE_MESSAGE, isAzarisHost, isAzarisUrl, isLoopbackHost } from "./url";

/** Where agents' downloads go and uploads come from: ~/Downloads/Azaris. */
export const STAGING_DIR = ["Downloads", "Azaris"] as const;
const STAGING = STAGING_DIR.join("/");

const DOMAINS = new Set([
  "Accessibility",
  "Audits",
  "Browser",
  "CSS",
  "Console",
  "DOM",
  "DOMDebugger",
  "DOMSnapshot",
  "Debugger",
  "Emulation",
  "Fetch",
  "IO",
  "Input",
  "Inspector",
  "Log",
  "Network",
  "Overlay",
  "Page",
  "Performance",
  "Profiler",
  "Runtime",
  "Target",
]);

/** Browser and Target act on the whole browser: these only. */
const BROWSER_WIDE = new Set([
  "Browser.cancelDownload",
  "Browser.close",
  "Browser.getVersion",
  "Browser.getWindowBounds",
  "Browser.getWindowForTarget",
  "Browser.grantPermissions",
  "Browser.resetPermissions",
  "Browser.setContentsSize",
  "Browser.setDownloadBehavior",
  "Browser.setPermission",
  "Browser.setWindowBounds",
  "Target.activateTarget",
  "Target.attachToTarget",
  "Target.autoAttachRelated",
  "Target.closeTarget",
  "Target.createBrowserContext",
  "Target.createTarget",
  "Target.detachFromTarget",
  "Target.disposeBrowserContext",
  "Target.getBrowserContexts",
  "Target.getTargetInfo",
  "Target.getTargets",
  "Target.setAutoAttach",
  "Target.setDiscoverTargets",
]);

const REFUSED: Record<string, string> = {
  "Network.getAllCookies": "Agents can't read this Chrome's cookies. Use the page itself.",
  "Network.clearBrowserCookies": "Agents can't clear this Chrome's logins.",
  "Network.loadNetworkResource": "Agents can't load a file or address that way. Open the page instead.",
  "Network.setRequestInterception": "Use Fetch.enable instead.",
  "Network.continueInterceptedRequest": "Use Fetch.enable instead.",
  "Page.addCompilationCache": "That isn't available to agents.",
};

export type RawVerdict =
  /** Send it on with these params. */
  | { params: Record<string, unknown> }
  /** Answer this; Chrome isn't asked. */
  | { answer: Record<string, unknown> }
  | { refuse: string };

export interface RawPolicyOptions {
  /** Pages on this Mac itself: agents are fenced off from its localhost, here too. */
  loopback: boolean;
  /** Whether a file is really in the staging folder (default: by its path alone). */
  staged?(path: string): boolean;
  /** Where downloads are sent, whatever folder is asked for (default: only a staging path passes). */
  downloadDir?: string;
}

/** A path in some home's staging folder, by its text alone. */
export function looksStaged(p: string): boolean {
  return p.startsWith("/") && p.includes(`/${STAGING}/`) && !p.split("/").includes("..");
}

/** Why an agent may not have a page at `url` open to it, or null when it may. */
export function pageRefusal(url: string, o: Pick<RawPolicyOptions, "loopback">): string | null {
  // A new tab or frame, before it has an address (":" is how Chrome puts it for a frame).
  if (url === "" || url === ":") return null;
  if (isAzarisUrl(url)) return AZARIS_PAGE_MESSAGE;
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return `Not a valid URL: ${url.slice(0, 200)}`;
  }
  switch (u.protocol) {
    case "http:":
    case "https:":
      if (!o.loopback && isLoopbackHost(u.hostname)) return "Agents can't open pages on this Mac's own localhost.";
      return null;
    case "about:":
      // Chrome turns other about: addresses into chrome:// ones.
      return /^about:(blank|srcdoc)\b/.test(u.href) ? null : "Agents can only open web pages (got about:)";
    // A page's own: what it holds came from a page that was let through.
    case "blob:":
    case "data:":
    case "chrome-error:":
      return null;
    default:
      return `Agents can only open web pages (got ${u.protocol})`;
  }
}

/** An address as an agent asks for it, or as it's let through: Chrome gets the parsed form, not the text. */
function address(params: Record<string, unknown>, o: RawPolicyOptions): RawVerdict {
  if (params.url === undefined || params.url === "") return { params };
  if (typeof params.url !== "string") return { refuse: "url must be a string." };
  const no = pageRefusal(params.url, o);
  if (no) return { refuse: no };
  const u = new URL(params.url);
  return { params: { ...params, url: u.protocol === "data:" ? params.url.trim() : u.href } };
}

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : []);

/** Decides one command from an agent. */
export function checkRawCommand(method: string, params: Record<string, unknown>, o: RawPolicyOptions): RawVerdict {
  const domain = method.slice(0, method.indexOf("."));
  const refused = Object.hasOwn(REFUSED, method) ? REFUSED[method] : undefined;
  if (refused) return { refuse: refused };
  if (!DOMAINS.has(domain) || ((domain === "Browser" || domain === "Target") && !BROWSER_WIDE.has(method))) return { refuse: `'${method}' isn't available to agents.` };
  const staged = o.staged ?? looksStaged;
  switch (method) {
    case "Page.navigate":
    case "Target.createTarget":
    case "Fetch.continueRequest":
      // The last one's url replaces the request's own, out of the page's sight.
      return address(params, o);
    // The owner's Chrome, or one other agents use.
    case "Browser.close":
      return { answer: {} };
    // Messages wrapped in messages aren't read here: flat sessions only.
    case "Target.attachToTarget":
      return params.flatten === true ? { params } : { refuse: "Attach with flatten: true." };
    case "Target.setAutoAttach":
      return params.autoAttach !== true || params.flatten === true ? { params } : { refuse: "Attach with flatten: true." };
    case "Browser.setDownloadBehavior":
    case "Page.setDownloadBehavior": {
      if (params.behavior !== "allow" && params.behavior !== "allowAndName") return { params };
      if (o.downloadDir) return { params: { ...params, downloadPath: o.downloadDir } };
      return looksStaged(`${String(params.downloadPath)}/`) ? { params } : { refuse: `Downloads go to ~/${STAGING}.` };
    }
    // Chrome's own guard between web pages and this Mac: its network, and who can hear and see through it.
    case "Browser.grantPermissions":
    case "Browser.setPermission":
      return /local.?network|loopback|capture|camera|microphone/i.test(JSON.stringify([params.permissions, params.permission]))
        ? { refuse: "The owner decides which sites may use this Mac's network, camera, microphone and screen." }
        : { params };
    // Its sites could read any other, this Mac's localhost included.
    case "Target.createBrowserContext":
      return { params: { ...params, originsWithUniversalNetworkAccess: undefined } };
    case "DOM.setFileInputFiles":
      return strings(params.files).every(staged) ? { params } : { refuse: `Agents can only upload files from ~/${STAGING}. Put the file there first.` };
    case "Input.dispatchDragEvent":
      return strings((params.data as { files?: unknown } | undefined)?.files).every(staged) ? { params } : { refuse: `Agents can only upload files from ~/${STAGING}. Put the file there first.` };
    // Script that ignores which site it's on.
    case "Page.createIsolatedWorld":
      return { params: { ...params, grantUniveralAccess: false } };
    // Only the page's own: urls would name any site's.
    case "Network.getCookies":
      return { params: {} };
    case "Network.setCookie":
    case "Network.deleteCookies":
      return ownCookie(params) ? { refuse: AZARIS_PAGE_MESSAGE } : { params };
    case "Network.setCookies":
      return Array.isArray(params.cookies) && params.cookies.some((c) => ownCookie((c ?? {}) as Record<string, unknown>)) ? { refuse: AZARIS_PAGE_MESSAGE } : { params };
    default:
      return { params };
  }
}

/** A cookie of Azaris's own sites, or the sign-in of a workspace on this computer (services/local/session.go). */
export function ownCookie(c: Record<string, unknown>): boolean {
  if (typeof c.name === "string" && /^azaris_\d+$/.test(c.name)) return true;
  return (typeof c.domain === "string" && isAzarisHost(c.domain.replace(/^\./, ""))) || (typeof c.url === "string" && isAzarisUrl(c.url));
}
