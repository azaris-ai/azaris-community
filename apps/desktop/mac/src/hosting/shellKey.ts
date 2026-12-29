// Hands this launch's Terminal-tab key (macShell.ts) to azarisd, which adds it
// to the platform's shell requests; and the live view's (hostChrome.ts) the
// same way. The daemon holds it only while this
// connection is open, so the link stays connected for as long as the app
// runs, and reconnects and sends it again whenever the daemon comes up: after
// setup, after an update restarts it, after a crash.

import { HOST_SOCKET, HostClient, HostError } from "./hostClient";

export interface ShellKeyLinkOptions {
  key: string;
  /** view.key for the live view's. Default shell.key. */
  verb?: "shell.key" | "view.key";
  log(msg: string): void;
  socketPath?: string;
  connect?: (socketPath: string) => Promise<HostClient>;
  /** Reconnect backoff, ms. */
  retry?: { min: number; max: number };
}

export interface ShellKeyLink {
  /** Try now instead of waiting out the backoff (the daemon was just set up). */
  kick(): void;
  stop(): void;
}

export function createShellKeyLink(o: ShellKeyLinkOptions): ShellKeyLink {
  const socketPath = o.socketPath ?? HOST_SOCKET;
  const connect = o.connect ?? ((p: string) => HostClient.connect(p));
  const { min, max } = o.retry ?? { min: 1_000, max: 15_000 };
  let delay = min;
  let client: HostClient | null = null;
  let connecting = false;
  let timer: NodeJS.Timeout | null = null;
  let stopped = false;
  let lastError = "";

  const later = (): void => {
    if (stopped || timer) return;
    timer = setTimeout(() => {
      timer = null;
      void attempt();
    }, delay);
    delay = Math.min(delay * 2, max);
  };

  async function attempt(): Promise<void> {
    if (stopped || client || connecting) return;
    connecting = true;
    let c: HostClient;
    try {
      c = await connect(socketPath);
    } catch {
      connecting = false;
      later();
      return;
    }
    connecting = false;
    if (stopped) {
      c.close();
      return;
    }
    client = c;
    c.onClose(() => drop(c));
    try {
      await c.call(o.verb ?? "shell.key", { key: o.key });
      delay = min;
      lastError = "";
    } catch (err) {
      const msg = err instanceof HostError ? err.message : String(err);
      if (msg !== lastError) o.log(`${o.verb === "view.key" ? "live view" : "terminal"}: azarisd didn't take this launch's key: ${msg}`);
      lastError = msg;
      // An older daemon (unknown verb) or a non-admin's app (forbidden)
      // won't change its answer on this connection: keep it, and a restart
      // onto a new build closes it. A lost or stuck one is redialed.
      if (err instanceof HostError && (err.code === "timeout" || err.code === "unavailable")) drop(c);
    }
  }

  function drop(c: HostClient): void {
    if (client !== c) return;
    client = null;
    c.close();
    later();
  }

  void attempt();
  return {
    kick() {
      if (stopped || client || connecting) return;
      if (timer) clearTimeout(timer);
      timer = null;
      delay = min;
      void attempt();
    },
    stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
      timer = null;
      client?.close();
      client = null;
    },
  };
}
