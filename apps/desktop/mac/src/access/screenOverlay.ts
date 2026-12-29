// While an agent drives the screen: a banner "<agent> is using your
// screen" with Pause, shown on every screen action and gone a few seconds
// after the last one (or, while the chat window has stepped aside, once it's
// back: stepAside.ts); and a red ring marking where a click will land while
// the owner decides. Both are hidden from screenshots (windows.ts).
import { BrowserWindow, ipcMain, screen } from "electron";
import { IPC, type OverlayView } from "../shared/ipc";
import { createOverlayWindow, isTrustedSender } from "../windows/windows";

const BANNER_W = 360;
const BANNER_H = 44;
const MARKER = 48;
const LINGER_MS = 6000;

export interface ScreenOverlay {
  acting(agentName: string, at?: { x: number; y: number }): void;
  /** While on, the banner doesn't time out; off lets it go. */
  hold(on: boolean): void;
  uncover(at: { x: number; y: number }): Promise<void>;
  marker: { show(x: number, y: number): void; hide(): void };
}

export function createScreenOverlay(onPause: () => void): ScreenOverlay {
  let banner: BrowserWindow | null = null;
  let marker: BrowserWindow | null = null;
  let view: OverlayView = { agentName: "" };
  let timer: NodeJS.Timeout | undefined;
  let held = false;

  ipcMain.handle(IPC.overlayGet, (e) => (isTrustedSender(e) ? view : null));
  ipcMain.handle(IPC.overlayPause, (e) => {
    if (!isTrustedSender(e)) return;
    banner?.hide();
    onPause();
  });

  const live = (w: BrowserWindow | null): w is BrowserWindow => w !== null && !w.isDestroyed();

  /** Top centre of the main display, or bottom centre when `at` is under the top spot. */
  function place(w: BrowserWindow, at?: { x: number; y: number }): void {
    const wa = screen.getPrimaryDisplay().workArea;
    const x = Math.round(wa.x + (wa.width - BANNER_W) / 2);
    let y = wa.y + 8;
    const near = (top: number) => at && at.x >= x - 16 && at.x <= x + BANNER_W + 16 && at.y >= top - 16 && at.y <= top + BANNER_H + 16;
    if (near(y)) y = wa.y + wa.height - BANNER_H - 8;
    w.setBounds({ x, y, width: BANNER_W, height: BANNER_H });
  }

  return {
    acting(agentName, at) {
      view = { agentName };
      if (!live(banner)) banner = createOverlayWindow("overlay", BANNER_W, BANNER_H, false);
      place(banner, at);
      banner.webContents.send(IPC.overlayUpdate, view);
      banner.showInactive();
      clearTimeout(timer);
      timer = setTimeout(() => {
        timer = undefined;
        if (live(banner) && !held) banner.hide();
      }, LINGER_MS);
    },
    hold(on) {
      held = on;
      // Let go after the linger already ran out: nothing else would hide it.
      if (!on && timer === undefined && live(banner)) banner.hide();
    },
    async uncover(at) {
      if (!live(banner) || !banner.isVisible()) return;
      const b = banner.getBounds();
      if (at.x < b.x - 16 || at.x > b.x + b.width + 16 || at.y < b.y - 16 || at.y > b.y + b.height + 16) return;
      banner.hide();
      await new Promise((r) => setTimeout(r, 120));
    },
    marker: {
      show(x, y) {
        if (!live(marker)) marker = createOverlayWindow("marker", MARKER, MARKER, true);
        marker.setBounds({ x: Math.round(x - MARKER / 2), y: Math.round(y - MARKER / 2), width: MARKER, height: MARKER });
        marker.showInactive();
      },
      hide() {
        if (live(marker)) marker.hide();
      },
    },
  };
}
