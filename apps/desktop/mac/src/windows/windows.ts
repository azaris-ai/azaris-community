// The Mac module's own windows: approvals, pairing, the permission guide and
// the screen-control banner. Each is local HTML from dist/mac/renderer, served
// as azaris-app://renderer (pages.ts), sandboxed, with a narrow preload. They
// share a session of their own that keeps nothing on disk and can load nothing
// else, so no workspace or Cloud page can reach them and they reach no network.
//
// The app registers the azaris-app scheme itself, once, before it is ready
// (app-protocol.cjs).
import { app, BrowserWindow, session, type IpcMainInvokeEvent, type Session } from "electron";
import path from "node:path";
import { APP_SCHEME, pageUrl, RENDERER_ORIGIN, serveRenderer } from "./pages";

const rendererDir = () => path.join(__dirname, "renderer");
const preloadPath = () => path.join(__dirname, "preload.js");

export type Page = "pairing" | "activity" | "approval" | "settings" | "console" | "overlay" | "marker" | "permission";

export interface WindowOptions {
  page: Page;
  width: number;
  height: number;
  title: string;
  alwaysOnTop?: boolean;
  resizable?: boolean;
}

let opened: (win: BrowserWindow, page: Page) => void = () => undefined;

/** Called with every window as it opens, so the app can give it a role (app-window.cjs). */
export function onWindowOpened(cb: (win: BrowserWindow, page: Page) => void): void {
  opened = cb;
}

let pagesSession: Session | null = null;

/** The session of these pages, made with the first window. */
function localSession(): Session {
  if (pagesSession) return pagesSession;
  // No "persist:", so it lives in memory only.
  const s = session.fromPartition("azaris-mac-pages");
  s.protocol.handle(APP_SCHEME, (req) => serveRenderer(rendererDir(), req.url));
  s.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
  s.setPermissionCheckHandler(() => false);
  s.setDevicePermissionHandler(() => false);
  s.webRequest.onBeforeRequest((details, cb) => {
    cb({ cancel: !(details.url.startsWith(`${RENDERER_ORIGIN}/`) || details.url.startsWith("devtools://")) });
  });
  pagesSession = s;
  return s;
}

const webPreferences = (): Electron.WebPreferences => ({
  session: localSession(),
  preload: preloadPath(),
  contextIsolation: true,
  nodeIntegration: false,
  sandbox: true,
  webSecurity: true,
  webviewTag: false,
  allowRunningInsecureContent: false,
  spellcheck: false,
  devTools: !app.isPackaged,
});

/** These windows stay on the page they opened with. */
function lock(win: BrowserWindow, page: Page): void {
  const contents = win.webContents;
  contents.setWindowOpenHandler(() => ({ action: "deny" }));
  contents.on("will-navigate", (ev) => ev.preventDefault());
  contents.on("will-redirect", (ev) => ev.preventDefault());
  contents.on("will-attach-webview", (ev) => ev.preventDefault());
  opened(win, page);
}

export function createSecureWindow(o: WindowOptions): BrowserWindow {
  const win = new BrowserWindow({
    width: o.width,
    height: o.height,
    title: o.title,
    show: false,
    resizable: o.resizable ?? false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    alwaysOnTop: o.alwaysOnTop ?? false,
    backgroundColor: "#ffffff",
    webPreferences: webPreferences(),
  });
  lock(win, o.page);
  if (o.alwaysOnTop) win.setAlwaysOnTop(true, "floating");
  win.once("ready-to-show", () => win.show());
  void win.loadURL(pageUrl(o.page));
  return win;
}

/**
 * A frameless, transparent, never-focused window above everything (the
 * screen-control banner and click marker). Hidden from screenshots, so the
 * agent never sees or aims at it. clickThrough: mouse events pass to what's
 * underneath.
 */
export function createOverlayWindow(page: Page, width: number, height: number, clickThrough: boolean): BrowserWindow {
  const win = new BrowserWindow({
    width,
    height,
    show: false,
    frame: false,
    transparent: true,
    hasShadow: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    focusable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    webPreferences: webPreferences(),
  });
  lock(win, page);
  win.setAlwaysOnTop(true, "screen-saver");
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  win.setContentProtection(true);
  if (clickThrough) win.setIgnoreMouseEvents(true);
  void win.loadURL(pageUrl(page));
  return win;
}

/** True when an IPC call comes from one of these pages, in the session only they use. */
export function isTrustedSender(e: Pick<IpcMainInvokeEvent, "sender" | "senderFrame">): boolean {
  if (!pagesSession || e.sender.session !== pagesSession) return false;
  return e.senderFrame?.url.startsWith(`${RENDERER_ORIGIN}/`) === true;
}
