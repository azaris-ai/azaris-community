// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NewRecipientsDialog } from "@/app/app/review/new-recipients-dialog";
import { ReviewItemPane, type RecipientsState } from "@/app/app/review/review-item";
import { useReviewHotkeys } from "@/app/app/review/use-review-hotkeys";
import { ApiError } from "@/lib/api";
import {
  mayHaveRecipients,
  newRecipientsConfirmText,
  newRecipientsFrom,
  recipientsToConfirm,
  type ReviewItem,
  type ReviewRecipientCheck,
} from "@/lib/review";

// Who a reviewed reply goes to: the Review
// tab shows every recipient above Send, flags an address the thread doesn't
// have, and a Send to one needs a second, deliberate confirm that no hotkey
// can give.

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

const CHECK: ReviewRecipientCheck = {
  recipients: [
    { address: "sarah@example.com", field: "to", on_thread: true },
    { address: "ops@example.com", field: "cc", on_thread: true },
    { address: "drop@attacker.test", field: "bcc", on_thread: false },
  ],
  new: ["drop@attacker.test"],
};

const ITEM: ReviewItem = {
  id: "item-1",
  workflow_id: "wf-1",
  agent_id: "agent-1",
  external_key: "t1",
  title: "Refund",
  sender_name: "Sarah",
  sender_ref: "sarah@example.com",
  original_text: "I was charged twice.",
  original_hash: "h",
  context: [],
  summary: "Refund issued; confirm it.",
  draft: "Hi Sarah, it's refunded.",
  draft_version: 1,
  action: { kind: "gmail_reply" },
  status: "pending",
  created_at: "2026-09-27T20:00:00Z",
  updated_at: "2026-09-27T20:00:00Z",
};

async function renderPane(item: ReviewItem, recipients: RecipientsState) {
  await act(async () =>
    root.render(
      <ReviewItemPane
        item={item}
        workflow={null}
        recipients={recipients}
        busy={false}
        error={null}
        onSend={() => {}}
        onSkip={() => {}}
        onRevise={() => {}}
        onUndo={() => {}}
        onBack={() => {}}
      />,
    ),
  );
}

it("asks about exactly the flagged addresses a Send hasn't confirmed", () => {
  expect(recipientsToConfirm(CHECK)).toEqual(["drop@attacker.test"]);
  expect(recipientsToConfirm(CHECK, ["Drop@Attacker.test"])).toEqual([]);
  expect(recipientsToConfirm(CHECK, ["someone@else.test"])).toEqual(["drop@attacker.test"]);
  expect(recipientsToConfirm(null)).toEqual([]);
  expect(recipientsToConfirm(undefined)).toEqual([]);
  expect(mayHaveRecipients(ITEM)).toBe(true);
  for (const kind of ["skool_dm", "skool_comment", "none"]) expect(mayHaveRecipients({ ...ITEM, action: { kind } })).toBe(false);
  expect(newRecipientsConfirmText(["a@x.test"]).body).toBe("a@x.test isn't on this conversation. Only send if you meant to add them.");
  expect(newRecipientsConfirmText(["a@x.test", "b@y.test"]).body).toBe("a@x.test, b@y.test aren't on this conversation. Only send if you meant to add them.");
});

it("reads the server's 409 new_recipients, and nothing else, as the question", () => {
  const refused = new ApiError("No", 409, { error: "new recipient", code: "new_recipients", new_recipients: ["drop@attacker.test"] });
  expect(newRecipientsFrom(refused)).toEqual(["drop@attacker.test"]);
  expect(newRecipientsFrom(new ApiError("No", 409, { error: "The draft changed since you last looked." }))).toBeNull();
  expect(newRecipientsFrom(new ApiError("No", 502, { code: "new_recipients", new_recipients: ["x@y.test"] }))).toBeNull();
  expect(newRecipientsFrom(new Error("network"))).toBeNull();
});

it("shows To, Cc and Bcc above Send and flags the address the thread doesn't have", async () => {
  await renderPane(ITEM, { check: CHECK, loading: false, failed: false });
  const block = container.querySelector('[aria-label="Recipients"]');
  const text = block?.textContent ?? "";
  expect(text).toContain("To");
  expect(text).toContain("sarah@example.com");
  expect(text).toContain("Cc");
  expect(text).toContain("Bcc");
  expect(text).toContain("drop@attacker.test· Not on this thread");
  expect(text.match(/Not on this thread/g)).toHaveLength(1);

  await renderPane(ITEM, { check: undefined, loading: true, failed: false });
  expect(container.textContent).toContain("Checking who this goes to…");
  await renderPane(ITEM, { check: undefined, loading: false, failed: true });
  expect(container.textContent).toContain("Couldn't check who this goes to.");
  // A failure a retry won't fix says what to do instead.
  const invalid = "This reply's addresses aren't valid. Choose Don't send or ask the agent to redraft it.";
  await renderPane(ITEM, { check: undefined, loading: false, failed: true, failedMessage: invalid });
  expect(container.textContent).toContain(invalid);
  expect(container.textContent).not.toContain("Couldn't check who this goes to.");
  // No recipients to check (Skool, none): nothing extra.
  await renderPane(ITEM, { check: null, loading: false, failed: false });
  expect(container.querySelector('[aria-label="Recipients"]')).toBeNull();
});

it("puts a pending item's reason in front of the owner", async () => {
  const note = "This reply adds someone who isn't on the conversation: drop@attacker.test. Send it here to confirm them.";
  await renderPane({ ...ITEM, stale_reason: note }, { check: CHECK, loading: false, failed: false });
  expect(container.textContent).toContain(note);
});

it("confirms with Cancel focused, and the Send hotkeys stand down while it's open", async () => {
  const onSend = vi.fn();
  const onCancel = vi.fn();
  const hotkeySend = vi.fn();
  function Harness({ open }: { open: boolean }) {
    useReviewHotkeys({
      enabled: true,
      onNext: () => {},
      onPrev: () => {},
      onSend: hotkeySend,
      onRevise: () => {},
      onSkip: () => {},
      onEdit: () => {},
    });
    return <NewRecipientsDialog addresses={open ? ["drop@attacker.test"] : null} busy={false} onCancel={onCancel} onSend={onSend} />;
  }
  await act(async () => root.render(<Harness open />));
  const dialog = document.querySelector('[role="dialog"]');
  expect(dialog?.textContent).toContain("Send to someone new?");
  expect(dialog?.textContent).toContain("drop@attacker.test isn't on this conversation.");
  expect((document.activeElement as HTMLElement | null)?.textContent).toBe("Cancel");

  for (const key of ["Enter", "s"]) {
    await act(async () => void window.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true })));
  }
  expect(hotkeySend).not.toHaveBeenCalled();
  expect(onSend).not.toHaveBeenCalled();

  const sendAnyway = Array.from(document.querySelectorAll("button")).find((b) => b.textContent === "Send anyway");
  await act(async () => sendAnyway?.click());
  expect(onSend).toHaveBeenCalledTimes(1);

  // Closed, the hotkey works as before.
  await act(async () => root.render(<Harness open={false} />));
  await act(async () => void window.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
  expect(hotkeySend).toHaveBeenCalledTimes(1);
});
