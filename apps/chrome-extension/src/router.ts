// App → extension messages: {id, type:"cdp_call", tool, args} in,
// {id, type:"cdp_result", ok, content|error} out. Calls run one at a time so
// two actions never interleave on a page.

import { ALL_HANDLED_TOOLS, BrowserError, runBrowserTool, type BrowserContent, type TabHost } from "../../desktop/mac/src/shared/browser";

export type ResultMessage =
  | { id: string; type: "cdp_result"; ok: true; content: BrowserContent[] }
  | { id: string; type: "cdp_result"; ok: false; error: { code: string; message: string } };

export interface ScopedHostSource {
  scoped(): { host: TabHost; stopped: Promise<never>; dispose(): void };
}

export interface RouterDeps {
  host: ScopedHostSource;
  post(msg: ResultMessage): void;
  run?: typeof runBrowserTool;
}

export class Router {
  private chain: Promise<unknown> = Promise.resolve();

  constructor(private readonly deps: RouterDeps) {}

  /** Handles one message from the app. Returns when its result (if any) was posted. */
  handle(msg: unknown): Promise<void> {
    if (typeof msg !== "object" || msg === null) return Promise.resolve();
    const m = msg as Record<string, unknown>;
    if (m.type !== "cdp_call") return Promise.resolve();
    const id = typeof m.id === "string" ? m.id : "";
    if (!id) return Promise.resolve();
    const tool = typeof m.tool === "string" ? m.tool : "";
    const args = typeof m.args === "object" && m.args !== null && !Array.isArray(m.args) ? (m.args as Record<string, unknown>) : {};
    const next = this.chain.then(() => this.run(id, tool, args));
    this.chain = next.catch(() => {});
    return next;
  }

  private async run(id: string, tool: string, args: Record<string, unknown>): Promise<void> {
    if (!ALL_HANDLED_TOOLS.has(tool)) {
      this.deps.post({ id, type: "cdp_result", ok: false, error: { code: "unsupported", message: `The Azaris extension doesn't handle ${tool}.` } });
      return;
    }
    const scope = this.deps.host.scoped();
    try {
      const content = await Promise.race([(this.deps.run ?? runBrowserTool)(scope.host, tool, args), scope.stopped]);
      this.deps.post({ id, type: "cdp_result", ok: true, content });
    } catch (err) {
      const error =
        err instanceof BrowserError
          ? { code: err.code, message: err.message }
          : { code: "internal", message: `Chrome couldn't do ${tool}: ${err instanceof Error ? err.message : String(err)}` };
      this.deps.post({ id, type: "cdp_result", ok: false, error });
    } finally {
      scope.dispose();
    }
  }
}
