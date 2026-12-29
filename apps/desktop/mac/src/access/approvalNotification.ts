// The Mac's side of an approval when remote approvals are on: a macOS
// notification instead of a window landing on the screen. macOS cuts long
// notifications without a word, so one offers Allow only when it shows the
// whole request; otherwise Review opens the full approval window. "Always
// allow" is never on a notification. Clicking it opens the agent's chat,
// where the same request waits as a card. Dismissing it answers nothing: the
// card, or the timeout, still decides.
import { Notification } from "electron";
import type { ApprovalDecision, ApprovalView, PresentedApproval, Presenter } from "./approvals";
import { fitsCard } from "./remoteApprovals";

/** What macOS surely shows of a notification: one line of title, two of text. */
const MAX_TITLE = 40;
const MAX_BODY = 80;

/** Length in Latin letters: Chinese, Japanese, Korean and emoji are twice as wide. */
const width = (s: string) => [...s].reduce((n, c) => n + (c >= "\u1100" && !/[\u2000-\u2bff]/.test(c) ? 2 : 1), 0);

const titleOf = (view: ApprovalView) => `${view.agentName || "Your agent"} wants to: ${view.action ?? "do something"}`;

/** True when the notification itself is the complete request. */
export function notificationShowsAll(view: ApprovalView): boolean {
  return !view.detail && width(titleOf(view)) <= MAX_TITLE && width(view.summary) <= MAX_BODY;
}

export interface NotificationDeps {
  openChat(agentId: string | undefined): void;
  /** The approval window. */
  review: Presenter;
}

export function notificationPresenter(deps: NotificationDeps): Presenter {
  return (view): PresentedApproval => {
    // One too long for the chat has no card there, and a notification can be
    // missed or turned off: the window, or the owner might never see it.
    if (!Notification.isSupported() || !fitsCard(view)) return deps.review(view);
    let resolve!: (d: ApprovalDecision | null) => void;
    const answer = new Promise<ApprovalDecision | null>((r) => (resolve = r));
    let window: PresentedApproval | null = null;
    const review = () => {
      if (window) return;
      window = deps.review(view);
      void window.answer.then(resolve);
    };
    const whole = notificationShowsAll(view);
    const n = new Notification({
      title: titleOf(view),
      body: view.summary,
      actions: [
        { type: "button", text: whole ? "Allow" : "Review…" },
        { type: "button", text: "Don't allow" },
      ],
      timeoutType: "never",
    });
    n.on("action", (_e, index) => {
      if (index === 1) resolve("deny");
      else if (index === 0 && whole) resolve("allow");
      else review();
    });
    n.on("click", () => deps.openChat(view.agentId));
    n.show();
    return {
      answer,
      close: () => {
        n.close();
        window?.close();
      },
    };
  };
}
