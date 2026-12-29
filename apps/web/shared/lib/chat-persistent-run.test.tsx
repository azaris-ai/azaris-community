// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ChatContent } from "@/app/_components/chat-content";
import type { ChatMessage } from "@/lib/chat-types";

// A reply on Persistent can take hours. Its status line stays the whole time,
// counts from when the server started it, and says the tab can be closed. The
// clock is all that is drawn again as it ticks: the reply above it can hold
// hours of steps.

const drawn = vi.hoisted(() => ({ replies: 0 }));
vi.mock("@/app/_components/markdown", async (real) => ({
  ...(await real<typeof import("@/app/_components/markdown")>()),
  Markdown: ({ children }: { children: string }) => {
    drawn.replies += 1;
    return <p>{children}</p>;
  },
}));

const NOW = Date.parse("2026-12-26T18:14:00Z");
const HOUR = 3_600_000;
let root: Root;
let container: HTMLDivElement;
let queryClient: QueryClient;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers({ now: NOW });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} }));
  Element.prototype.scrollIntoView = () => {};
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  drawn.replies = 0;
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  queryClient.clear();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const asked: ChatMessage = { id: "u1", role: "user", content: "Audit every contract" };
const reply = (extra: Partial<ChatMessage> = {}): ChatMessage => ({
  id: "a1", role: "assistant", content: "I have read 40 of them.", lastEvent: "text", streaming: true, at: NOW - 60_000, ...extra,
});
async function show(message: ChatMessage, persistentRun?: { startedAt?: number } | null) {
  await act(async () =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <ChatContent agentName="Berry" messages={[asked, message]} isStreaming={!!message.streaming} onStop={() => {}} persistentRun={persistentRun} />
      </QueryClientProvider>,
    ),
  );
}
const text = () => container.querySelector("[data-transcript]")!.textContent!;
const NOTE = "You can close this tab. Your agent keeps working, and the reply will be here.";

it("says how long it has worked, from the server's start, and that the tab can close", async () => {
  await show(reply(), { startedAt: NOW - 2 * HOUR - 14 * 60_000 });
  expect(text()).toContain("Working for 2h 14m");
  expect(text()).toContain(NOTE);
  expect(container.querySelector('button[aria-label="Stop"]')).toBeTruthy();
  // Spoken once, not at every tick.
  expect(container.querySelector("[aria-live=off]")?.textContent).toBe("Working for 2h 14m");
  expect(container.querySelector("[role=status]")?.textContent).toBe(NOTE);
});

it("ticks without drawing the reply again", async () => {
  await show(reply(), { startedAt: NOW - 59 * 60_000 });
  expect(text()).toContain("Working for 59m");
  const before = drawn.replies;
  await act(async () => vi.advanceTimersByTimeAsync(61_000));
  expect(text()).toContain("Working for 1h");
  expect(drawn.replies).toBe(before);
});

it("counts from the message when the server's start isn't known", async () => {
  await show(reply(), {});
  expect(text()).toContain("Working for 1m");
});

it("lets a question or a lost connection say so instead", async () => {
  const question = { id: "q", runId: "r", questionId: "q", question: "Which year?", options: [], multiSelect: false, status: "pending" as const };
  await show(reply({ questions: [question] }), { startedAt: NOW - HOUR });
  expect(text()).toContain("Waiting for your answer");
  expect(text()).not.toContain(NOTE);
  await show(reply({ notice: "Reconnecting to this reply" }), { startedAt: NOW - HOUR });
  expect(text()).toContain("Reconnecting to this reply");
  expect(text()).not.toContain(NOTE);
});

it("leaves any other reply as it was, and says nothing once this one is over", async () => {
  await show(reply());
  expect(text()).not.toContain("Working");
  await show(reply({ content: "", lastEvent: undefined }));
  expect(text()).toContain("Working for 1m");
  expect(text()).not.toContain(NOTE);
  await show(reply({ streaming: false }), { startedAt: NOW - HOUR });
  expect(text()).not.toContain("Working for");
  expect(text()).not.toContain(NOTE);
});
