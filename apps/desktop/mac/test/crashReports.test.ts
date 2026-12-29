import { describe, expect, it, vi } from "vitest";

vi.mock("@sentry/electron/main", () => ({
  IPCMode: { Classic: 1, Protocol: 2, Both: 3 },
  init: vi.fn(),
  captureConsoleIntegration: vi.fn(() => ({ name: "CaptureConsole" })),
  captureException: vi.fn(),
  flush: vi.fn(async () => true),
}));

import * as Sentry from "@sentry/electron/main";
import {
  DROPPED_INTEGRATIONS,
  isNetworkError,
  isNoise,
  reportUncaught,
  scrubEvent,
  startCrashReports,
  uncaughtExceptionHandler,
} from "../src/telemetry/crashReports";

// Crash and error reports say what broke and where, never whose Mac it was
// or what was on it (crashReports.ts).

const dsn = "https://reports.example/1";

describe("crash report scrubbing", () => {
  const home = "/Users/jsmith";

  it("writes the home folder as ~ and drops the user, the Mac's name and the device name", () => {
    const event = {
      message: "ENOENT: no such file or directory, open '/Users/jsmith/Documents/Taxes 2025.pdf'",
      server_name: "Janes-MacBook-Pro",
      user: { id: "x", ip_address: "1.2.3.4" },
      contexts: { device: { name: "Jane's MacBook Pro", arch: "arm64" } },
      exception: {
        values: [
          {
            value: "failed reading /Users/jsmith/Desktop/notes.txt",
            stacktrace: { frames: [{ filename: "/Applications/Azaris Desktop.app/Contents/Resources/app.asar/dist/main.js", lineno: 10 }] },
          },
        ],
      },
      breadcrumbs: [{ message: "opened /Users/other/Library/x" }],
    };
    const out = scrubEvent(event, home);
    expect(out.message).toBe("ENOENT: no such file or directory, open '~/Documents/Taxes 2025.pdf'");
    expect(out.exception.values[0]!.value).toBe("failed reading ~/Desktop/notes.txt");
    expect(out.exception.values[0]!.stacktrace.frames[0]!.filename).toContain("app.asar/dist/main.js");
    expect(out.breadcrumbs[0]!.message).toBe("opened /Users/~/Library/x");
    expect(out).not.toHaveProperty("server_name");
    expect(out).not.toHaveProperty("user");
    expect(out.contexts.device).toEqual({ arch: "arm64" });
    expect(JSON.stringify(out)).not.toContain("jsmith");
  });

  it("drops the integrations that would send screens, variables, URLs or console lines", () => {
    for (const name of ["Screenshots", "LocalVariablesAsync", "Console", "ElectronNet", "NodeFetch", "PreloadInjection"]) {
      expect(DROPPED_INTEGRATIONS.has(name)).toBe(true);
    }
  });

  it("does nothing in a build that has no address, or before Mac access is on", () => {
    vi.mocked(Sentry.init).mockClear();
    startCrashReports({ enabled: true, version: "0.0.0", environment: "test" });
    startCrashReports({ enabled: false, version: "0.0.0", environment: "test", dsn });
    expect(Sentry.init).not.toHaveBeenCalled();
  });
});

describe("uncaught exceptions in the main process", () => {
  const errno = (code: string, message: string) => Object.assign(new Error(message), { code });
  const flushPromises = () => new Promise((r) => setTimeout(r, 0));

  it("knows a network errno from a real crash", () => {
    expect(isNetworkError(errno("ETIMEDOUT", "read ETIMEDOUT"))).toBe(true);
    for (const code of ["ECONNRESET", "ECONNREFUSED", "EPIPE", "ENOTFOUND", "EAI_AGAIN", "ENETUNREACH", "EHOSTUNREACH"]) {
      expect(isNetworkError(errno(code, code))).toBe(true);
    }
    expect(isNetworkError(errno("ENOENT", "no such file"))).toBe(false);
    expect(isNetworkError(new TypeError("Cannot read properties of undefined"))).toBe(false);
    expect(isNetworkError("ETIMEDOUT")).toBe(false);
    expect(isNetworkError(null)).toBe(false);
  });

  it("reports a network errno as a warning with no error box", async () => {
    const report = vi.fn(async () => undefined);
    const showFatal = vi.fn();
    const warn = vi.fn();
    uncaughtExceptionHandler({ report, showFatal, warn })(errno("ETIMEDOUT", "read ETIMEDOUT"));
    await flushPromises();
    expect(report).toHaveBeenCalledWith(expect.objectContaining({ code: "ETIMEDOUT" }), "warning");
    expect(warn).toHaveBeenCalledTimes(1);
    expect(showFatal).not.toHaveBeenCalled();
  });

  it("still reports anything else as fatal and shows the error box once it's sent", async () => {
    const order: string[] = [];
    const report = vi.fn(async (_e: unknown, level: string) => void order.push(`report:${level}`));
    const showFatal = vi.fn(() => void order.push("box"));
    const err = new TypeError("boom");
    uncaughtExceptionHandler({ report, showFatal, warn: vi.fn() })(err);
    await flushPromises();
    expect(order).toEqual(["report:fatal", "box"]);
    expect(showFatal).toHaveBeenCalledWith(err);
  });

  it("shows the box even when the report fails", async () => {
    const showFatal = vi.fn();
    uncaughtExceptionHandler({ report: () => Promise.reject(new Error("offline")), showFatal, warn: vi.fn() })(new Error("boom"));
    await flushPromises();
    expect(showFatal).toHaveBeenCalledTimes(1);
  });

  it("sends the report at the given level and waits for it", async () => {
    const err = new Error("x");
    await reportUncaught(err, "warning");
    expect(Sentry.captureException).toHaveBeenCalledWith(err, expect.objectContaining({ captureContext: { level: "warning" } }));
    expect(Sentry.flush).toHaveBeenCalled();
  });
});

describe("console noise", () => {
  it("drops offline page loads and MaxListenersExceededWarning lines", () => {
    for (const code of ["ERR_INTERNET_DISCONNECTED", "ERR_NAME_NOT_RESOLVED", "ERR_CONNECTION_RESET", "ERR_NETWORK_CHANGED"]) {
      expect(isNoise({ logger: "console", message: `Failed to load URL: https://azaris.ai/app with error: ${code}` })).toBe(true);
    }
    expect(isNoise({ logger: "console", exception: { values: [{ type: "Error", value: "ERR_INTERNET_DISCONNECTED (-106) loading 'https://azaris.ai/app'" }] } })).toBe(true);
    expect(isNoise({ logger: "console", message: "(node:123) MaxListenersExceededWarning: Possible EventEmitter memory leak detected." })).toBe(true);
  });

  it("keeps real console errors and anything that isn't a console line", () => {
    expect(isNoise({ logger: "console", message: "pairing failed TypeError: x is undefined" })).toBe(false);
    expect(isNoise({ message: "ERR_INTERNET_DISCONNECTED" })).toBe(false);
  });

  it("wires the filter and leaves uncaught exceptions to the app", () => {
    startCrashReports({ enabled: true, version: "0.0.0", environment: "test", dsn });
    const opts = vi.mocked(Sentry.init).mock.calls.at(-1)![0] as {
      integrations: (d: { name: string }[]) => { name: string }[];
      beforeSend: (e: unknown) => unknown;
    };
    const names = opts.integrations([{ name: "OnUncaughtException" }, { name: "OnUnhandledRejection" }, { name: "Screenshots" }]).map((i) => i.name);
    expect(names).toEqual(["OnUnhandledRejection", "CaptureConsole"]);
    // Its own page scheme would take the place of the app's.
    expect(vi.mocked(Sentry.init).mock.calls.at(-1)![0]).toMatchObject({ ipcMode: Sentry.IPCMode.Classic });
    expect(opts.beforeSend({ logger: "console", message: "Failed to load URL: x with error: ERR_NAME_NOT_RESOLVED" })).toBeNull();
    expect(opts.beforeSend({ message: "real" })).toEqual({ message: "real" });
  });
});
