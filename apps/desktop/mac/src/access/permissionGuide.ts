// Walks the owner into a macOS permission instead of leaving them to find
// it: System Settings opens on the right list (or macOS shows its own
// prompt) and a small window says what to turn on, with the app icon to drag
// in. It watches until macOS reports the permission, then moves to the next
// one or closes. Started by turning a switch on, by "Allow…" in Settings, or
// (after the owner says yes in a dialog) by an agent's call macOS refused.
import { app, BrowserWindow, dialog, ipcMain, nativeImage, screen } from "electron";
import path from "node:path";
import { IPC, type MacPermissionKind, type PermissionGuideView } from "../shared/ipc";
import { permissionCopy, shouldOffer } from "./permissions";
import { createSecureWindow, isTrustedSender } from "../windows/windows";

export interface PermissionGuideDeps {
  /** Whether macOS gives Azaris the permission now (a fresh helper check). */
  granted(kind: MacPermissionKind): Promise<boolean>;
  /** macOS's own prompt where there is one, else the System Settings pane. */
  open(kind: MacPermissionKind): Promise<void>;
  /** A permission changed: refresh Settings → Your computer. */
  changed(): void;
}

export interface PermissionGuide {
  /** Walk through these, skipping any already on. */
  start(kinds: MacPermissionKind[]): Promise<void>;
  /** After an agent was refused: ask the owner first (rate-limited). */
  offer(kind: MacPermissionKind, agentName: string): Promise<void>;
}

const POLL_MS = 2000;
const GIVE_UP_MS = 10 * 60_000;

/** The .app the owner drags into a Privacy list. */
function appBundle(): string {
  // <name>.app/Contents/MacOS/<name>
  return path.resolve(process.execPath, "..", "..", "..");
}

export function createPermissionGuide(d: PermissionGuideDeps): PermissionGuide {
  // System Settings lists the app under its .app's name.
  const appName = path.basename(appBundle(), ".app");
  const copyFor = permissionCopy(appName);
  let win: BrowserWindow | null = null;
  let queue: MacPermissionKind[] = [];
  let view: PermissionGuideView | null = null;
  let timer: NodeJS.Timeout | undefined;
  let startedAt = 0;
  // Permissions finished in this walk-through, for "Step n of m".
  let done = 0;
  const offered = new Map<MacPermissionKind, number>();

  const live = () => win !== null && !win.isDestroyed();
  const push = () => {
    if (live() && view) win!.webContents.send(IPC.permissionUpdate, view);
  };

  function stop(): void {
    clearTimeout(timer);
    timer = undefined;
    queue = [];
    view = null;
    done = 0;
    if (live()) win!.close();
    win = null;
  }

  ipcMain.handle(IPC.permissionGet, (e) => (isTrustedSender(e) ? view : null));
  ipcMain.handle(IPC.permissionClose, (e) => {
    if (isTrustedSender(e)) stop();
  });
  ipcMain.handle(IPC.permissionNext, (e) => {
    if (isTrustedSender(e) && view?.granted) void next();
  });
  ipcMain.handle(IPC.permissionRestart, (e) => {
    if (!isTrustedSender(e)) return;
    // Some permissions (Full Disk Access) only apply after a relaunch.
    app.relaunch();
    app.exit(0);
  });
  ipcMain.on(IPC.permissionDrag, (e) => {
    if (!isTrustedSender(e)) return;
    const icon = nativeImage.createFromPath(path.join(__dirname, "renderer", "icon.png")).resize({ width: 64, height: 64 });
    e.sender.startDrag({ file: appBundle(), icon });
  });

  function showWindow(): void {
    if (!live()) {
      win = createSecureWindow({ page: "permission", width: 400, height: 400, title: "Set up Azaris", alwaysOnTop: true });
      win.on("closed", () => {
        win = null;
        clearTimeout(timer);
        queue = [];
      });
      // Beside System Settings, not on top of it.
      const wa = screen.getPrimaryDisplay().workArea;
      win.setPosition(wa.x + wa.width - 400 - 24, wa.y + 24);
    }
    push();
  }

  async function next(): Promise<void> {
    clearTimeout(timer);
    let kind: MacPermissionKind | undefined;
    while ((kind = queue.shift()) !== undefined) {
      if (!(await d.granted(kind).catch(() => false))) break;
      done += 1;
    }
    if (kind === undefined) {
      stop();
      return;
    }
    const copy = copyFor[kind];
    view = {
      app: appName,
      kind,
      title: copy.title,
      body: copy.body,
      draggable: copy.draggable,
      granted: false,
      more: queue.length,
      why: copy.why,
      steps: copy.steps,
      restart: copy.restart,
      step: done + 1,
      total: done + 1 + queue.length,
    };
    showWindow();
    await d.open(kind).catch(() => undefined);
    startedAt = Date.now();
    const current = kind;
    const tick = async () => {
      if (!live() || view?.kind !== current) return;
      if (await d.granted(current).catch(() => false)) {
        view = { ...view, granted: true, more: queue.length, total: done + 1 + queue.length };
        done += 1;
        push();
        d.changed();
        // One that needs a restart waits for the owner: Restart now, or Next / Later.
        if (!view.restart) timer = setTimeout(() => void next(), 1500);
        return;
      }
      if (Date.now() - startedAt > GIVE_UP_MS) return;
      timer = setTimeout(() => void tick(), POLL_MS);
    };
    timer = setTimeout(() => void tick(), POLL_MS);
  }

  async function start(kinds: MacPermissionKind[]): Promise<void> {
    queue = [...new Set([...(view && !view.granted ? [view.kind] : []), ...queue, ...kinds])];
    await next();
  }

  return {
    start,
    async offer(kind, agentName) {
      if (live() || !shouldOffer(kind, offered, Date.now())) return;
      if (await d.granted(kind).catch(() => false)) return;
      offered.set(kind, Date.now());
      const who = agentName || "Your agent";
      app.dock?.bounce("informational");
      const r = await dialog.showMessageBox({
        type: "info",
        message: `${who} tried to ${copyFor[kind].attempted}`,
        detail: `macOS hasn't given Azaris permission for that yet. Set it up now? It takes a few seconds in System Settings.`,
        buttons: ["Set up", "Not now"],
        defaultId: 0,
        cancelId: 1,
      });
      if (r.response === 0) await start([kind]);
    },
  };
}
