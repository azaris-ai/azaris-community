// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CallPill, type CallPhase } from "@/app/app/azaris/call-pill";
import { ChatContent } from "@/app/_components/chat-content";
import type { ChatMessage } from "@/lib/chat-types";

// Speak as a call on the chat (speakCall): the call button beside the
// composer's mic, the pill at the top of the conversation, and the live
// bubble the owner's words fill before they send.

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

const AGENT = { id: "agent-1", name: "Berry" };

function pill(phase: CallPhase, props: Partial<React.ComponentProps<typeof CallPill>> = {}) {
  const handlers = { onSend: vi.fn(), onToggleMute: vi.fn(), onResume: vi.fn(), onEnd: vi.fn() };
  return {
    handlers,
    render: () =>
      act(async () =>
        root.render(
          React.createElement(CallPill, { agent: AGENT, phase, muted: phase === "muted", since: Date.now() - 65_000, canSend: false, ...handlers, ...props }),
        ),
      ),
  };
}

const button = (label: string) => container.querySelector(`button[aria-label="${label}"]`) as HTMLButtonElement | null;

it("the pill shows whose call it is, what it is doing and for how long, with mute and hang up", async () => {
  const { handlers, render } = pill("listening");
  await render();
  const group = container.querySelector('[data-testid="call-pill"]')!;
  expect(group.getAttribute("aria-label")).toBe("Call with Berry");
  expect(group.textContent).toContain("Berry");
  expect(group.textContent).toContain("Listening");
  expect(group.textContent).toContain("1:05");
  await act(async () => button("Mute")!.click());
  expect(handlers.onToggleMute).toHaveBeenCalledOnce();
  await act(async () => button("Hang up")!.click());
  expect(handlers.onEnd).toHaveBeenCalledOnce();
  expect(button("Resume the call")).toBeNull();
});

it("the speaker button turns the agent's voice off and on, and says which", async () => {
  const onToggleSpeaker = vi.fn();
  const { render } = pill("speaking", { onToggleSpeaker });
  await render();
  const off = button("Mute Berry's voice")!;
  expect(off.getAttribute("aria-pressed")).toBe("false");
  await act(async () => off.click());
  expect(onToggleSpeaker).toHaveBeenCalledOnce();
  await act(async () =>
    root.render(
      React.createElement(CallPill, {
        agent: AGENT, phase: "speaking", muted: false, since: null, canSend: false, speakerOff: true, onToggleSpeaker,
        onSend: vi.fn(), onToggleMute: vi.fn(), onResume: vi.fn(), onEnd: vi.fn(),
      }),
    ),
  );
  expect(button("Turn Berry's voice on")!.getAttribute("aria-pressed")).toBe("true");
});

it("Azaris mode is offered only when the call can open it, and the press opens it", async () => {
  const { render } = pill("listening");
  await render();
  expect(button("Open Azaris mode")).toBeNull();
  const onExpand = vi.fn();
  const expandable = pill("listening", { onExpand });
  await expandable.render();
  await act(async () => button("Open Azaris mode")!.click());
  expect(onExpand).toHaveBeenCalledOnce();
  expect(expandable.handlers.onEnd).not.toHaveBeenCalled();
});

it("with Quick replies on, the pill says so; the face, name and Quick open the voice settings", async () => {
  await pill("listening").render();
  expect(container.textContent).not.toContain("Quick");
  expect(button("Berry's voice settings")).toBeNull();

  const onOpenSettings = vi.fn();
  const quick = pill("listening", { quickReplies: true, onOpenSettings });
  await quick.render();
  const lead = button("Berry's voice settings")!;
  expect(lead.textContent).toContain("Berry");
  expect(lead.textContent).toContain("Quick");
  expect(lead.querySelector('[title="Quick replies: faster, but thinks less deeply"]')).not.toBeNull();
  expect(lead.querySelector('[data-testid="call-face"]')).not.toBeNull();
  await act(async () => lead.click());
  expect(onOpenSettings).toHaveBeenCalledOnce();
  expect(quick.handlers.onEnd).not.toHaveBeenCalled();

  // Paused, the line is for why: no chip.
  await pill("paused", { quickReplies: true, onOpenSettings }).render();
  expect(container.textContent).not.toContain("Quick");
});

it("muted through the agent's turn, the button still says unmute, so a second press doesn't undo it", async () => {
  // The phase is "speaking" while the agent talks, muted or not.
  for (const phase of ["speaking", "thinking"] as const) {
    const { render } = pill(phase, { muted: true });
    await render();
    expect(button("Unmute")!.getAttribute("aria-pressed")).toBe("true");
    expect(button("Mute")).toBeNull();
  }
});

it("muted, the button says unmute and is pressed", async () => {
  const { render } = pill("muted");
  await render();
  const unmute = button("Unmute")!;
  expect(unmute.getAttribute("aria-pressed")).toBe("true");
  expect(container.textContent).toContain("Muted");
});

it("connecting has no clock yet, and mute can be pressed before the line is up", async () => {
  const { render } = pill("connecting");
  await render();
  expect(container.textContent).toContain("Connecting…");
  expect(container.textContent).not.toContain("1:05");
  // The call holds the mute and gives it to the voice as it starts.
  expect(button("Mute")!.disabled).toBe(false);
  expect(button("Hang up")!.disabled).toBe(false);
});

it("paused says why and offers Resume in place of mute; hang up still ends it", async () => {
  const { handlers, render } = pill("paused", { error: "Paused after a quiet spell" });
  await render();
  expect(container.textContent).toContain("Paused after a quiet spell");
  expect(container.textContent).not.toContain("1:05");
  expect(button("Mute")).toBeNull();
  expect(button("Mute Berry's voice")).toBeNull();
  await act(async () => button("Resume the call")!.click());
  expect(handlers.onResume).toHaveBeenCalledOnce();
  await act(async () => button("Hang up")!.click());
  expect(handlers.onEnd).toHaveBeenCalledOnce();
});

it("paused without a reason says so", async () => {
  const { render } = pill("paused");
  await render();
  expect(container.textContent).toContain("Call paused");
});

it("the agent's note takes the status line, and Send shows when replies wait for a press", async () => {
  const { handlers, render } = pill("listening", { note: "Waiting for you — say yes or no", canSend: true });
  await render();
  expect(container.textContent).toContain("Waiting for you — say yes or no");
  expect(container.textContent).toContain("1:05");
  const send = [...container.querySelectorAll("button")].find((b) => b.textContent === "Send")!;
  await act(async () => send.click());
  expect(handlers.onSend).toHaveBeenCalledOnce();
});

async function renderChat(props: Partial<React.ComponentProps<typeof ChatContent>> = {}) {
  await act(async () =>
    root.render(
      React.createElement(
        QueryClientProvider,
        { client: queryClient },
        React.createElement(ChatContent, {
          agentName: "Berry",
          messages: [] as ChatMessage[],
          isStreaming: false,
          allowDictation: false,
          ...props,
        }),
      ),
    ),
  );
}

async function type(value: string) {
  const el = container.querySelector("textarea") as HTMLTextAreaElement;
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
  await act(async () => {
    setter.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

const callButton = () => container.querySelector('[data-testid="call-button"]') as HTMLButtonElement | null;
const sendButton = () => container.querySelector('button[title="Send"]') as HTMLButtonElement | null;

it("an empty box offers the call where Send would be; writing brings Send back", async () => {
  const onStartCall = vi.fn();
  await renderChat({ onStartCall });
  expect(sendButton()).toBeNull();
  // A waveform, not the word (Grok's voice button); named for screen readers.
  expect(callButton()!.textContent).toBe("");
  expect(callButton()!.getAttribute("aria-label")).toBe("Speak with your agent");
  expect(callButton()!.querySelectorAll("svg rect")).toHaveLength(5);
  await act(async () => callButton()!.click());
  expect(onStartCall).toHaveBeenCalledOnce();
  await type("hello");
  expect(callButton()).toBeNull();
  expect(sendButton()).not.toBeNull();
  await type("");
  expect(callButton()).not.toBeNull();
});

it("without the call (flag off, or a call already on) the composer is as it was", async () => {
  await renderChat();
  expect(callButton()).toBeNull();
  expect(sendButton()).not.toBeNull();
});

it("the call waits for the voice path to be known, so the press can start the audio itself", async () => {
  const onStartCall = vi.fn();
  await renderChat({ onStartCall, callReady: false });
  expect(callButton()!.disabled).toBe(true);
  await renderChat({ onStartCall, callReady: true });
  expect(callButton()!.disabled).toBe(false);
});

it("a locked composer locks the call too", async () => {
  await renderChat({ onStartCall: vi.fn(), disabled: true, disabledReason: "Restarting agent..." });
  expect(callButton()!.disabled).toBe(true);
});

it("the words being said show as a live bubble at the end of the conversation", async () => {
  const messages: ChatMessage[] = [{ id: "m1", role: "assistant", content: "Hi there." } as ChatMessage];
  await renderChat({ messages, liveSpeech: "what's on my calendar" });
  const live = container.querySelector('[data-testid="live-speech"]')!;
  expect(live.textContent).toContain("what's on my calendar");
  await renderChat({ messages, liveSpeech: "  " });
  expect(container.querySelector('[data-testid="live-speech"]')).toBeNull();
});
