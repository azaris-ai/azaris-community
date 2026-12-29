// The local console's main-process side:
// chat with the agents on this Mac through azarisd, with no cloud in the
// path. One lazily (re)connected HostClient; every renderer call is a typed
// verb, so the window can do nothing the daemon's console role doesn't allow.

import { HOST_SOCKET, HostClient, HostError } from "./hostClient";
import type { InstallResult } from "./installExecutor";
import type { ConsoleAgent, ConsoleEvent, ConsoleStatus } from "../shared/ipc";

export interface ConsoleService {
  status(): Promise<ConsoleStatus>;
  agents(): Promise<ConsoleAgent[]>;
  /** Streams events to emit; resolves when the run ends. */
  send(chatId: string, agentId: string, input: string, sessionId: string, emit: (e: ConsoleEvent) => void): Promise<void>;
  approve(agentId: string, runId: string, choice: "once" | "session" | "always" | "deny"): Promise<void>;
  stop(agentId: string, runId: string): Promise<void>;
  /** Hands a boot bundle to azarisd (runtime.install); throws HostError. */
  install(bundle: Record<string, unknown>): Promise<InstallResult>;
  close(): void;
}

export interface ConsoleOptions {
  socketPath?: string;
  connect?: (socketPath: string) => Promise<HostClient>;
}

export function createConsoleService(o: ConsoleOptions = {}): ConsoleService {
  const socketPath = o.socketPath ?? HOST_SOCKET;
  const connect = o.connect ?? ((p: string) => HostClient.connect(p));
  let client: HostClient | null = null;
  let connecting: Promise<HostClient> | null = null;

  const get = (): Promise<HostClient> => {
    if (client) return Promise.resolve(client);
    if (!connecting) {
      connecting = connect(socketPath)
        .then((c) => {
          client = c;
          c.onClose(() => {
            if (client === c) client = null;
          });
          return c;
        })
        .finally(() => {
          connecting = null;
        });
    }
    return connecting;
  };

  const message = (err: unknown): string => (err instanceof HostError ? err.message : "Couldn't reach the Azaris daemon on this Mac.");

  return {
    async status() {
      try {
        const c = await get();
        const [hello, st] = await Promise.all([c.hello(), c.status()]);
        const agents = Array.isArray(st.agents) ? (st.agents as { health?: string }[]) : [];
        const agent = agents.length === 0 ? "not_installed" : agents.every((a) => a.health === "healthy") ? "healthy" : "starting";
        return { reachable: true, role: hello.role, mode: st.mode, vm: typeof st.vm === "string" ? st.vm : "unknown", agent };
      } catch (err) {
        return { reachable: false, role: null, mode: null, vm: null, agent: null, message: message(err) };
      }
    },
    async agents() {
      const c = await get();
      const list = await c.call<{ id: string; name: string; kind: string }[]>("agents.list");
      return list.map((a) => ({ id: a.id, name: a.name || "Agent", kind: a.kind }));
    },
    async send(chatId, agentId, input, sessionId, emit) {
      try {
        const c = await get();
        await c.callStream("chat.send", { agent_id: agentId, input, session_id: sessionId }, (ev) => {
          const e = ev as { type?: string; run_id?: string; event?: string; data?: unknown };
          if (e.type === "run" && typeof e.run_id === "string") emit({ chatId, type: "run", runId: e.run_id });
          else if (e.type === "event" && typeof e.event === "string") emit({ chatId, type: "event", event: e.event, data: e.data });
        });
        emit({ chatId, type: "end" });
      } catch (err) {
        emit({ chatId, type: "error", message: message(err) });
      }
    },
    async approve(agentId, runId, choice) {
      const c = await get();
      await c.call("chat.approve", { agent_id: agentId, run_id: runId, choice });
    },
    async stop(agentId, runId) {
      const c = await get();
      await c.call("chat.stop", { agent_id: agentId, run_id: runId });
    },
    async install(bundle) {
      const c = await get();
      // A first install can pull the agent image, then waits (up to 3 min)
      // for the agent to answer: minutes, not seconds.
      return c.call<InstallResult>("runtime.install", bundle, { timeoutMs: 8 * 60_000 });
    },
    close() {
      client?.close();
      client = null;
    },
  };
}
