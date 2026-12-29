// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ChatContent } from "@/app/_components/chat-content";
import type { ChatMessage } from "@/lib/chat-types";

// A picture has no height until it loads, so a chat that opened at its latest
// message must follow it down, unless the reader had scrolled up.

let root: Root;
let container: HTMLDivElement;
let queryClient: QueryClient;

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
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: false,
    media: query,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
  }));
  Element.prototype.scrollIntoView = () => {};
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  queryClient.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const messages: ChatMessage[] = [
  { id: "u1", role: "user", content: "Make a chart" },
  { id: "a1", role: "assistant", content: "Here it is." },
];

/** A chat 400px tall holding 1000px, grown to 1400px by a picture. */
async function open() {
  await act(async () =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <ChatContent agentName="Berry" messages={messages} transcriptEnd={<img alt="chart" />} />
      </QueryClientProvider>,
    ),
  );
  const chat = container.querySelector<HTMLElement>("[data-transcript]")!;
  let height = 1000;
  Object.defineProperty(chat, "clientHeight", { value: 400 });
  Object.defineProperty(chat, "scrollHeight", { get: () => height });
  // As a browser does: no further than the end.
  let top = 600;
  Object.defineProperty(chat, "scrollTop", { get: () => top, set: (to: number) => (top = Math.min(to, height - 400)) });
  const scrollTo = (to: number) =>
    act(async () => {
      chat.scrollTop = to;
      chat.dispatchEvent(new Event("scroll"));
    });
  const grow = (to: number) => {
    height = to;
  };
  const load = (to = 1400) =>
    act(async () => {
      grow(to);
      container.querySelector('img[alt="chart"]')!.dispatchEvent(new Event("load"));
    });
  return { chat, scrollTo, grow, load };
}

it("stays at the latest message when a picture arrives", async () => {
  const { chat, scrollTo, load } = await open();
  await scrollTo(600);
  await load();
  expect(chat.scrollTop).toBe(1000);
});

it("leaves someone reading further up where they are", async () => {
  const { chat, scrollTo, load } = await open();
  await scrollTo(600);
  await scrollTo(100);
  await load();
  expect(chat.scrollTop).toBe(100);
});

it("follows two pictures that land together", async () => {
  const { chat, scrollTo, grow, load } = await open();
  await scrollTo(600);
  await load(1400);
  // The second has its room before it says it loaded, and the first one's
  // scroll is told in between.
  grow(1800);
  await scrollTo(1000);
  await load(1800);
  expect(chat.scrollTop).toBe(1400);
});
