// Crash and error reports: what broke and where in our code. Native crashes
// (the app, a window or the GPU process), uncaught errors, unhandled
// rejections and the app's own console.error lines become events; a child
// process (the macOS helper) dying is reported too.
//
// Off unless three things hold: the build is an official one (identity.cjs
// telemetry), the owner turned Mac access on, and the build was given an
// address to report to. Source builds have no address, so they can't report.
//
// What never goes: screenshots, local variables, file contents, the URLs the
// app fetched, its console chatter as breadcrumbs, the Mac's name, or the
// owner's home folder (paths read "~/…"). Nothing is injected into a window.

import os from "node:os";
import * as Sentry from "@sentry/electron/main";
import type { MemoryReport } from "./memoryWatch";

/** Set by an official build (scripts/build.mjs); "" everywhere else. */
declare const __AZARIS_REPORTS_DSN__: string | undefined;
export const REPORTS_DSN = typeof __AZARIS_REPORTS_DSN__ === "string" ? __AZARIS_REPORTS_DSN__ : "";

/** Integrations that would send more than what broke and where. */
export const DROPPED_INTEGRATIONS = new Set([
  "Screenshots", // pictures of the windows: chats, files, the screen
  "LocalVariablesAsync", // values in the failing frames: could be file contents or tokens
  "Console", // every console line as a breadcrumb
  "ElectronNet", // URLs the main process fetched
  "NodeFetch", // the same, for fetch
  "PreloadInjection", // would put Sentry into the web app's window
  "RendererEventLoopBlock", // needs that injection
]);

/** `enabled`: this build may report and the owner has turned Mac access on. */
export function startCrashReports(opts: { enabled: boolean; version: string; environment: string; dsn?: string }): void {
  const dsn = opts.dsn ?? REPORTS_DSN;
  if (!opts.enabled || !dsn) return;
  Sentry.init({
    dsn,
    release: `azaris-desktop@${opts.version}`,
    environment: opts.environment,
    attachScreenshot: false,
    // No page reports through it. Its other way in would replace the app's own
    // azaris-app scheme, and can't start once the app is ready.
    ipcMode: Sentry.IPCMode.Classic,
    // The SDK's defaults collect users, headers, bodies and query strings;
    // a crash report needs none of them.
    dataCollection: {
      userInfo: false,
      cookies: false,
      httpHeaders: false,
      httpBodies: [],
      urlQueryParams: false,
      graphQL: { document: false, variables: false },
      genAI: { inputs: false, outputs: false },
      databaseQueryData: false,
      queues: false,
    },
    initialScope: { tags: { app: "desktop" } },
    integrations: (defaults) => [
      // The app reports uncaught exceptions itself (uncaughtExceptionHandler).
      ...defaults.filter((i) => !DROPPED_INTEGRATIONS.has(i.name) && i.name !== "OnUncaughtException"),
      Sentry.captureConsoleIntegration({ levels: ["error"] }),
    ],
    beforeSend: (event) => (isNoise(event) ? null : scrubEvent(event, os.homedir())),
    beforeBreadcrumb: (crumb) => scrubEvent(crumb, os.homedir()),
  });
}

/**
 * Socket errnos of a flaky or missing network. One that reaches the main
 * process uncaught ("read ETIMEDOUT" from a TLS socket after the Mac slept or
 * changed Wi-Fi) is not a crash: the tunnel redials on its own.
 */
export const NETWORK_ERRNOS = new Set(["ETIMEDOUT", "ECONNRESET", "ECONNREFUSED", "EPIPE", "ENOTFOUND", "EAI_AGAIN", "ENETUNREACH", "EHOSTUNREACH"]);

export function isNetworkError(err: unknown): boolean {
  const code = (err as { code?: unknown } | null | undefined)?.code;
  return typeof code === "string" && NETWORK_ERRNOS.has(code);
}

export interface UncaughtDeps {
  /** Sends the error at this level; resolves once it's flushed. */
  report(err: unknown, level: "warning" | "fatal"): Promise<void>;
  /** What an uncaught error has always done: log it and show Electron's error box. */
  showFatal(err: unknown): void;
  warn(message: string): void;
}

/**
 * The main process's uncaughtException listener. A network errno is reported
 * as a warning and nothing else happens (no "A JavaScript error occurred in
 * the main process" box); anything else is reported as fatal and then shows
 * the box, as before. Installing any listener silences Electron's own box, so
 * this one must show it.
 */
export function uncaughtExceptionHandler(d: UncaughtDeps): (err: unknown) => void {
  return (err) => {
    if (isNetworkError(err)) {
      d.warn(`network error outside any request (ignored): ${(err as Error)?.message ?? String(err)}`);
      void d.report(err, "warning").catch(() => undefined);
      return;
    }
    void d
      .report(err, "fatal")
      .catch(() => undefined)
      .then(() => d.showFatal(err));
  };
}

/** A heap threshold crossed (memoryWatch.ts): one warning, its numbers as context. */
export function reportMemory(r: MemoryReport): void {
  Sentry.captureMessage(`main process heap passed ${r.thresholdGb} GB`, {
    level: "warning",
    fingerprint: ["desktop.memory_watch"],
    contexts: { memory: { ...r } },
  });
}

/** Reports an uncaught exception (no-op when reports are off); waits up to 2 s to send it. */
export async function reportUncaught(err: unknown, level: "warning" | "fatal"): Promise<void> {
  Sentry.captureException(err, {
    originalException: err,
    captureContext: { level },
    data: { mechanism: { handled: level !== "fatal", type: "generic" } },
  });
  await Sentry.flush(2000);
}

/** Chromium's offline / network-changed load errors: the owner's Wi-Fi, not our bug. */
const OFFLINE_LOAD_ERROR = /\bERR_(INTERNET_DISCONNECTED|NAME_NOT_RESOLVED|CONNECTION_RESET|NETWORK_CHANGED|NETWORK_IO_SUSPENDED|ADDRESS_UNREACHABLE|CONNECTION_TIMED_OUT|TIMED_OUT)\b/;

/**
 * Console lines (captureConsole) that aren't worth an event: a page that
 * couldn't load because the Mac is offline, and Node's MaxListenersExceeded
 * warning. Exported for tests.
 */
export function isNoise(event: { logger?: string; message?: string; logentry?: { message?: string }; exception?: { values?: { type?: string; value?: string }[] } }): boolean {
  if (event.logger !== "console") return false;
  const text = [event.message, event.logentry?.message, ...(event.exception?.values ?? []).flatMap((v) => [v.type, v.value])].filter(Boolean).join("\n");
  return OFFLINE_LOAD_ERROR.test(text) || text.includes("MaxListenersExceededWarning");
}

/**
 * The event with the home folder written "~", the user's short name and the
 * Mac's name taken out, and no user or server name. Exported for tests.
 */
export function scrubEvent<T>(event: T, home: string): T {
  const user = home.split("/").filter(Boolean).pop() ?? "";
  const scrubbed = scrub(event, home, user) as T & { user?: unknown; server_name?: unknown; contexts?: { device?: { name?: unknown } } };
  if (scrubbed && typeof scrubbed === "object") {
    delete scrubbed.user;
    delete scrubbed.server_name;
    if (scrubbed.contexts?.device) delete scrubbed.contexts.device.name;
  }
  return scrubbed;
}

function scrub(value: unknown, home: string, user: string): unknown {
  if (typeof value === "string") return scrubText(value, home, user);
  if (Array.isArray(value)) return value.map((v) => scrub(v, home, user));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = scrub(v, home, user);
    return out;
  }
  return value;
}

function scrubText(s: string, home: string, user: string): string {
  let out = home.length > 1 ? s.split(home).join("~") : s;
  // Any other account's folder, and the name wherever else it appears.
  out = out.replace(/\/Users\/[^/\s"']+/g, "/Users/~");
  if (user.length >= 3) out = out.split(user).join("~");
  return out;
}
