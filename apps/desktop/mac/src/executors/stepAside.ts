// Screen control while the owner chats in Azaris: our window is the
// front app, so the agent's screenshot would show the chat and its typing and
// keys would be refused (they never go to our own windows). Before a screen
// action, Azaris steps aside: the main window hides and the app right behind
// it comes forward, as the owner last left it. Once the agent has been quiet
// for a while the chat window comes back, without taking focus. While it's
// away the "<agent> is using your screen" banner stays up, or the owner sees
// the app vanish and takes it for a crash.

export interface StepAsideDeps {
  selfPid: number;
  /** The front app's pid, from a fresh helper process. */
  frontmostPid(signal?: AbortSignal): Promise<number | undefined>;
  /** The app with the topmost normal window that isn't ours (it was right behind us). */
  nextApp(signal?: AbortSignal): Promise<number | undefined>;
  activate(pid: number, signal?: AbortSignal): Promise<void>;
  mainVisible(): boolean;
  hideMain(): void;
  /** Back on screen, not focused. */
  showMainInactive(): void;
  /** The chat window stepped aside (true) or came back (false). */
  steppedAside(away: boolean): void;
  restoreAfterMs: number;
  sleep(ms: number): Promise<void>;
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(handle: unknown): void;
}

export interface StepAside {
  /** Before a screen action: step aside if Azaris is in front. True when the chat window just hid. */
  before(signal?: AbortSignal): Promise<boolean>;
  /** After it (also on failure): the chat window returns once the agent goes quiet. */
  after(): void;
  /** Bring the chat window back now (Pause, a Dock click). */
  restoreNow(): void;
}

export function createStepAside(d: StepAsideDeps): StepAside {
  let hidden = false;
  let timer: unknown;

  const restore = () => {
    d.clearTimer(timer);
    timer = undefined;
    if (hidden && !d.mainVisible()) d.showMainInactive();
    if (hidden) d.steppedAside(false);
    hidden = false;
  };

  return {
    async before(signal) {
      d.clearTimer(timer);
      timer = undefined;
      if ((await d.frontmostPid(signal)) !== d.selfPid) return false;
      // Read before hiding: our window is still on top of the stack then.
      const next = await d.nextApp(signal);
      const hid = d.mainVisible();
      if (hid) {
        d.hideMain();
        hidden = true;
        d.steppedAside(true);
      }
      if (next !== undefined) await d.activate(next, signal);
      // Let the window server redraw before anything looks at the screen.
      await d.sleep(250);
      return hid;
    },
    after() {
      if (!hidden) return;
      d.clearTimer(timer);
      timer = d.setTimer(restore, d.restoreAfterMs);
    },
    restoreNow: restore,
  };
}

/** From the helper's `apps` answer: the first normal window, front to back, that isn't ours; else Finder. */
export function nextAppPid(apps: Record<string, unknown>, selfPid: number): number | undefined {
  const windows = Array.isArray(apps.windows) ? (apps.windows as Record<string, unknown>[]) : [];
  for (const w of windows) {
    if (typeof w.pid === "number" && w.pid !== selfPid && w.pid > 0) return w.pid;
  }
  const list = Array.isArray(apps.apps) ? (apps.apps as Record<string, unknown>[]) : [];
  const finder = list.find((a) => a.bundle === "com.apple.finder");
  return typeof finder?.pid === "number" ? finder.pid : undefined;
}
