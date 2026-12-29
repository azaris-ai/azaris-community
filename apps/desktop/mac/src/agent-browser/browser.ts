// One agent's own browser, on the agents' computer: the tools of
// ../shared/browser on a Chromium only this process can reach, and live views of
// it for the owner. What a page asks that nobody would see here (a question, a
// download, a file to choose) is answered or told to the agent.
import { promises as fsp } from "node:fs";
import path from "node:path";
import type { CdpPeer } from "../browser/cdpPeer";
import { LiveSession, viewMemory, type ShownChrome, type ViewSocket } from "../browser/liveSession";
import { restoreSessionCookies, saveSessionCookies } from "../browser/sessionCookies";
import { Tabs } from "../browser/tabs";
import { BrowserError, checkAgentUrl, normalizeRef, runBrowserTool, type BrowserContent } from "../shared/browser";

/** How long after the owner's last click or key a page's question is theirs. */
export const OWNER_ACTIVE_MS = 60_000;
/** How long the owner has to answer one. */
export const ANSWER_MS = 120_000;
const MAX_TABS = 8;
const REOPEN = 5;
const MAX_UPLOAD = 20;

// The profile already holds its cookies this openly: this computer has no keychain.
const plain = { isEncryptionAvailable: () => true, encryptString: (s: string) => Buffer.from(s), decryptString: (b: Buffer) => b.toString() };

export interface BrowserOptions {
  /** Chromium's user-data folder, in the agent's home. */
  profile: string;
  /** What a relative path is from, and where downloads go. */
  home: string;
  log(msg: string): void;
}

interface Dialog {
  type: string;
  message: string;
  defaultPrompt?: string;
}

interface View {
  session: LiveSession;
  hear(raw: string): void;
  say(msg: unknown): void;
}

const one = (s: string, max = 300) => {
  const line = s.replace(/\s+/g, " ").trim();
  return line.length > max ? line.slice(0, max - 1) + "…" : line;
};

/** The tools say what they say on a Mac. Here they have shorter names. */
const own = (s: string) => s.replaceAll("local_browser_", "browser_").replaceAll("the Azaris group", "your browser").replaceAll("Azaris tabs", "tabs");

export class AgentBrowser {
  private readonly tabs = new Tabs(async () => this.conn);
  private readonly views = new Map<string, View>();
  private readonly memory = viewMemory();
  /** For the agent, with the next answer. */
  private news: string[] = [];
  private acceptDialogs = false;
  private acting = false;
  private ownerAt = -Infinity;
  private asking: { answer(ok: boolean, text?: string): void; question: object } | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private readonly downloads = new Map<string, string>();
  private saved = "";

  constructor(
    private readonly conn: CdpPeer,
    private readonly o: BrowserOptions,
  ) {}

  private get downloadsDir(): string {
    return path.join(this.o.home, "Downloads");
  }
  private get tabsFile(): string {
    return path.join(this.o.profile, "azaris-tabs.json");
  }

  async start(): Promise<void> {
    const { conn } = this;
    this.tabs.watch(conn);
    conn.onAny("Page.javascriptDialogOpening", (p, session) => void this.dialog(p as Dialog, session));
    conn.on("Target.targetCreated", (p) => {
      const t = (p as { targetInfo: { type: string; openerId?: string; url: string } }).targetInfo;
      if (t.type === "page" && t.openerId && this.acting) this.news.push("A new tab opened. See browser_tabs.");
    });
    conn.on("Browser.downloadWillBegin", (p) => {
      const d = p as { guid: string; suggestedFilename: string };
      this.downloads.set(d.guid, one(d.suggestedFilename, 200));
    });
    conn.on("Browser.downloadProgress", (p) => {
      const d = p as { guid: string; state: string; filePath?: string };
      const name = this.downloads.get(d.guid);
      if (name === undefined || d.state === "inProgress") return;
      this.downloads.delete(d.guid);
      this.news.push(d.state === "completed" ? `A file was downloaded: ${d.filePath ?? path.join(this.downloadsDir, name)}` : `The download of ${name} stopped before it was complete.`);
    });
    await restoreSessionCookies(conn, this.o.profile, plain).catch((err: Error) => this.o.log(`cookies: ${err.message}`));
    await fsp.mkdir(this.downloadsDir, { recursive: true }).catch(() => {});
    await conn.send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: this.downloadsDir, eventsEnabled: true });
    await conn.send("Target.setDiscoverTargets", { discover: true });
    await this.reopen();
  }

  /** The pages that were open when it last closed. */
  private async reopen(): Promise<void> {
    let urls: unknown = [];
    try {
      urls = JSON.parse(await fsp.readFile(this.tabsFile, "utf8"));
    } catch {
      /* none */
    }
    for (const url of (Array.isArray(urls) ? urls : []).slice(0, REOPEN)) {
      try {
        await this.conn.send("Target.createTarget", { url: checkAgentUrl(url) });
      } catch {
        /* not one it may open */
      }
    }
    // Chromium's own first tab, once there is another.
    const { tabs } = await this.tabs.listTabs();
    const blank = tabs.find((t) => t.url === "about:blank");
    if (blank && tabs.length > 1) await this.closeTab(blank.id);
  }

  /** What the next start needs. Called now and then, because this computer can be stopped at any moment. */
  async save(): Promise<void> {
    const { tabs } = await this.tabs.listTabs();
    const urls = JSON.stringify(
      tabs
        .filter((t) => /^https?:/.test(t.url))
        .sort((a, b) => Number(b.active) - Number(a.active))
        .slice(0, REOPEN)
        .map((t) => t.url),
    );
    await saveSessionCookies(this.conn, this.o.profile, plain);
    if (urls === this.saved) return;
    await fsp.writeFile(this.tabsFile, urls, { mode: 0o600 });
    this.saved = urls;
  }

  async stop(): Promise<void> {
    for (const id of [...this.views.keys()]) this.closeView(id);
    await this.save().catch((err: Error) => this.o.log(`save: ${err.message}`));
    await this.conn.send("Browser.close", {}, undefined, 5_000).catch(() => {});
    this.conn.close();
  }

  // ---------- the agent ----------

  /** One at a time: two actions on a page at once would each see the other's half. */
  use(tool: string, args: Record<string, unknown>, signal: AbortSignal): Promise<BrowserContent[]> {
    const run = this.queue.then(async () => {
      if (signal.aborted) throw new BrowserError("timeout", "This was stopped.");
      this.acting = true;
      this.acceptDialogs = args.accept_dialog === true;
      try {
        const content = await this.run(tool, args);
        return this.withNews(content);
      } catch (err) {
        if (err instanceof BrowserError) throw new BrowserError(err.code, [own(err.message), ...this.news.splice(0)].join("\n"));
        throw err;
      } finally {
        this.acting = this.acceptDialogs = false;
      }
    });
    this.queue = run.catch(() => {});
    return run;
  }

  private withNews(content: BrowserContent[]): BrowserContent[] {
    const news = [...new Set(this.news.splice(0))];
    return news.length ? [{ type: "text", text: news.join("\n") }, ...content] : content;
  }

  private async run(tool: string, args: Record<string, unknown>): Promise<BrowserContent[]> {
    switch (tool) {
      case "browser_tabs": {
        const { tabs } = await this.tabs.listTabs();
        return [{ type: "text", text: tabs.map((t) => `${t.id}\t${t.active ? "active" : ""}\t${one(t.url, 2000)}\t${one(t.title)}`).join("\n") || "No tabs are open. Use browser_open." }];
      }
      case "browser_close": {
        const tab = Number(args.tab);
        if (!Number.isSafeInteger(tab)) throw new BrowserError("invalid", "tab must be a tab id from browser_tabs.");
        await this.closeTab(tab);
        return this.run("browser_tabs", {});
      }
      case "browser_upload":
        return this.upload(args);
      case "browser_open": {
        const { tabs } = await this.tabs.listTabs();
        if (tabs.length >= MAX_TABS)
          throw new BrowserError("invalid", `${tabs.length} tabs are open, the most there can be. Close some with browser_close, or load the page in one with browser_navigate.`);
        const blank = tabs.length === 1 && tabs[0]!.url === "about:blank" ? tabs[0]!.id : null;
        const content = await runBrowserTool(this.tabs, "local_browser_open", args).catch(async (err: unknown) => {
          // Nothing is there: the tab would only take up room.
          if (err instanceof BrowserError && err.code === "not_found") {
            const known = new Set(tabs.map((t) => t.id));
            for (const t of (await this.tabs.listTabs()).tabs) if (!known.has(t.id)) await this.closeTab(t.id);
          }
          throw err;
        });
        if (blank !== null) await this.closeTab(blank);
        return content;
      }
    }
    return runBrowserTool(this.tabs, tool.replace(/^browser_/, "local_browser_"), args);
  }

  private async closeTab(tab: number): Promise<void> {
    const targetId = await this.tabs.target(tab);
    const closed = new Promise<void>((resolve) => {
      const off = this.conn.on("Target.targetDestroyed", (p) => {
        if ((p as { targetId?: string }).targetId !== targetId) return;
        off();
        resolve();
      });
      setTimeout(() => (off(), resolve()), 2_000).unref();
    });
    await this.conn.send("Target.closeTarget", { targetId });
    await closed;
  }

  /** Gives files of the agent's to a page, at a file field or a button that opens one. */
  private async upload(args: Record<string, unknown>): Promise<BrowserContent[]> {
    const wanted = Array.isArray(args.paths) ? args.paths : [args.paths];
    if (!wanted.length || wanted.length > MAX_UPLOAD || !wanted.every((p): p is string => typeof p === "string" && p !== ""))
      throw new BrowserError("invalid", `paths must be 1 to ${MAX_UPLOAD} files.`);
    const files = wanted.map((p) => path.resolve(this.o.home, p.replace(/^~(?=\/)/, this.o.home)));
    for (const [i, file] of files.entries()) {
      if (!(await fsp.stat(file).catch(() => null))?.isFile()) throw new BrowserError("not_found", `There is no file at ${wanted[i]}.`);
    }
    if (!normalizeRef(args.ref)) throw new BrowserError("invalid", 'ref must look like "@e3": the file field, or the button that opens the file window.');
    const tab = args.tab === undefined || args.tab === null ? await this.tabs.defaultTab() : Number(args.tab);
    const engine = await this.tabs.engine(tab);
    await engine.upload(args.ref, files);
    return [{ type: "text", text: `Chose ${files.length === 1 ? "the file" : `${files.length} files`}. The page may still need you to send or save it.\n\n${await engine.snapshot()}` }];
  }

  // ---------- questions from pages ----------

  private async dialog(d: Dialog, session: string): Promise<void> {
    const answer = (accept: boolean, promptText?: string) =>
      this.conn.send("Page.handleJavaScriptDialog", { accept, ...(promptText !== undefined ? { promptText } : {}) }, session, 5_000).then(
        () => true,
        () => false, // another session of the same tab was first
      );
    // Nothing to decide: go on.
    if (d.type === "beforeunload") return void (await answer(true));
    if (d.type === "alert") {
      if (await answer(true)) this.news.push(`The page said: ${JSON.stringify(one(d.message))}`);
      return;
    }
    const views = [...this.views.values()];
    if (!this.acting && views.length && Date.now() - this.ownerAt < OWNER_ACTIVE_MS) {
      if (this.asking) return; // the other session's copy of this question
      const question = { type: "dialog", kind: d.type, message: d.message.slice(0, 2000), ...(d.type === "prompt" ? { value: (d.defaultPrompt ?? "").slice(0, 2000) } : {}) };
      const [ok, text] = await new Promise<[boolean, string?]>((resolve) => {
        const timer = setTimeout(() => resolve([false]), ANSWER_MS);
        this.asking = { question, answer: (yes, typed) => (clearTimeout(timer), resolve([yes, typed])) };
        for (const v of views) v.say(question);
      });
      this.asking = null;
      for (const v of this.views.values()) v.say({ type: "dialog", kind: "" });
      await answer(ok, d.type === "prompt" ? (text ?? "") : undefined);
      return;
    }
    const yes = this.acceptDialogs;
    if (await answer(yes, d.type === "prompt" ? (d.defaultPrompt ?? "") : undefined)) {
      this.news.push(`The page asked: ${JSON.stringify(one(d.message))} It was answered with ${yes ? "OK" : "Cancel. To answer OK, do the same again with accept_dialog: true"}.`);
    }
  }

  // ---------- the owner ----------

  /** A live view; say gets what liveSession.ts sends. */
  openView(id: string, say: (msg: string) => void, backlog: () => number): void {
    this.closeView(id);
    let hear: (raw: unknown) => void = () => {};
    let gone = () => {};
    let open = true;
    const socket: ViewSocket = {
      get readyState() {
        return open ? 1 : 3;
      },
      get bufferedAmount() {
        return backlog();
      },
      on(event: "message" | "close", cb: (raw?: unknown) => void) {
        if (event === "message") hear = cb;
        else gone = cb;
      },
      send: say,
      close: () => {
        if (!open) return;
        open = false;
        gone();
      },
    };
    const session = new LiveSession(socket, { open: async () => this.shownTo() }, this.o.log, this.memory);
    const view: View = { session, hear: (raw) => hear(raw), say: (msg) => say(JSON.stringify(msg)) };
    this.views.set(id, view);
    void session.start().then(() => this.asking && view.say(this.asking.question));
  }

  hear(id: string, msg: Record<string, unknown>): void {
    const view = this.views.get(id);
    if (!view) return;
    if (msg.type === "dialog") return this.asking?.answer(msg.ok === true, typeof msg.text === "string" ? msg.text.slice(0, 2000) : undefined);
    if (msg.type !== "mouse" || msg.event === "mousePressed") this.ownerAt = Date.now();
    view.hear(JSON.stringify(msg));
  }

  closeView(id: string): void {
    const view = this.views.get(id);
    if (!view) return;
    this.views.delete(id);
    view.session.close();
    if (!this.views.size) this.asking?.answer(false);
  }

  /** A share of the one connection: closing it lets go of the tabs this view attached to. */
  private shownTo(): ShownChrome {
    const { conn, tabs } = this;
    const offs: (() => void)[] = [];
    const sessions = new Set<string>();
    return {
      conn: {
        send: async (method: string, params?: Record<string, unknown>, session?: string, ms?: number) => {
          const r = await conn.send(method, params, session, ms);
          if (method === "Target.attachToTarget") sessions.add(String(r.sessionId));
          return r;
        },
        on: (event, cb, session) => {
          const off = conn.on(event, cb, session);
          offs.push(off);
          return off;
        },
        onClosed: (cb) => conn.onClosed(cb),
        close: () => {
          for (const off of offs) off();
          for (const sessionId of sessions) void conn.send("Target.detachFromTarget", { sessionId }).catch(() => {});
        },
      },
      yours: false,
      headless: true,
      recent: async () => (tabs.used ? [tabs.used] : []),
    };
  }
}
