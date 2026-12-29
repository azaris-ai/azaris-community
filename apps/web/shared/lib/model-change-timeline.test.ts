import { describe, expect, it } from "vitest";

import { buildChatTimeline, type ModelChangeEntry, type TimedMessage } from "./model-change-timeline";

const user = (at: number): TimedMessage & { id: string } => ({ id: `u${at}`, at, role: "user" });
const reply = (at?: number): TimedMessage & { id: string } => ({ id: `a${at ?? "live"}`, at, role: "assistant" });
const change = (label: string, at: number): ModelChangeEntry => ({ label, at });

const switches = (items: ReturnType<typeof buildChatTimeline>) =>
  items.filter((i) => i.kind === "model-change").map((i) => (i.kind === "model-change" ? i.label : ""));
const ids = (items: ReturnType<typeof buildChatTimeline>) =>
  items.map((i) => (i.kind === "message" ? (i.message as { id: string }).id : `switch:${i.label}`));

describe("buildChatTimeline", () => {
  it("shows a divider right before the first owner send after a switch, named for it", () => {
    const items = buildChatTimeline([reply(10), user(20)], [change("Claude Fable 5", 15)]);
    expect(ids(items)).toEqual(["a10", "switch:Claude Fable 5", "u20"]);
  });

  it("collapses several switches with no send between them into one divider, named for the latest", () => {
    // A reply, then switches to Opus and Kimi back to back,
    // then "hey" — only "Switched to Kimi K2.6" should show.
    const items = buildChatTimeline(
      [reply(10), user(40)],
      [change("Claude Opus 5", 15), change("Kimi K2.6", 25)],
    );
    expect(switches(items)).toEqual(["Kimi K2.6"]);
    expect(ids(items)).toEqual(["a10", "switch:Kimi K2.6", "u40"]);
  });

  it("shows nothing for a switch undone before anything is sent", () => {
    // Already on Standard (seeded before the window). A switch to Fable and
    // then back to Standard, with nothing sent between them, nets to no
    // change by the time the owner sends — nothing to announce.
    const items = buildChatTimeline(
      [user(10), reply(20), user(60)],
      [change("Azaris AI Standard", 5), change("Claude Fable 5", 30), change("Azaris AI Standard", 40)],
    );
    expect(switches(items)).toEqual([]);
  });

  it("shows no divider while a switch has nothing sent after it yet — no pending row at the bottom", () => {
    const items = buildChatTimeline([user(10), reply(20)], [change("Claude Fable 5", 30)]);
    expect(switches(items)).toEqual([]);
    expect(ids(items)).toEqual(["u10", "a20"]);
  });

  it("an in-flight reply never anchors a divider itself — only the next owner send does", () => {
    // A switch lands while the assistant is still streaming (no `at` yet):
    // the divider must not jump in front of that reply, only before
    // whatever the owner sends next.
    const items = buildChatTimeline([user(10), reply()], [change("Claude Fable 5", 20)]);
    expect(switches(items)).toEqual([]);
    const withNextSend = buildChatTimeline([user(10), reply(15), user(50)], [change("Claude Fable 5", 20)]);
    expect(ids(withNextSend)).toEqual(["u10", "a15", "switch:Claude Fable 5", "u50"]);
  });

  it("collapses old stacked switches the same way on a cold reload", () => {
    // Same rule, applied to a fully-loaded history: A/B before the first
    // send collapses to B; C/D before the second collapses to D. Four
    // stored switches, two dividers.
    const items = buildChatTimeline(
      [reply(5), user(30), reply(35), user(90)],
      [change("A", 10), change("B", 20), change("C", 50), change("D", 70)],
    );
    expect(ids(items)).toEqual(["a5", "switch:B", "u30", "a35", "switch:D", "u90"]);
  });

  it("drops a switch at or before the first loaded message — nothing above it to contrast", () => {
    const before = buildChatTimeline([user(10), user(20)], [change("Claude Fable 5", 5)]);
    expect(switches(before)).toEqual([]);
    const atFirst = buildChatTimeline([user(10), user(20)], [change("Claude Fable 5", 10)]);
    expect(switches(atFirst)).toEqual([]);
  });

  it("surfaces an older switch once an earlier page of messages loads (scrolling up)", () => {
    const newestPageOnly = buildChatTimeline([user(100), user(110)], [change("Claude Fable 5", 60)]);
    expect(switches(newestPageOnly)).toEqual([]);

    const withOlderPage = buildChatTimeline([user(10), user(100), user(110)], [change("Claude Fable 5", 60)]);
    expect(ids(withOlderPage)).toEqual(["u10", "switch:Claude Fable 5", "u100", "u110"]);
  });

  it("resurfaced older switches collapse to the latest too, not all of them", () => {
    // Newest page only: both switches predate the window, nothing to show.
    const newestPageOnly = buildChatTimeline([user(100)], [change("A", 10), change("B", 60)]);
    expect(switches(newestPageOnly)).toEqual([]);

    // Scrolling up reveals an earlier message from before either switch —
    // A and B now both fall inside the window, and collapse to just B.
    const withOlderPage = buildChatTimeline([user(1), user(100)], [change("A", 10), change("B", 60)]);
    expect(ids(withOlderPage)).toEqual(["u1", "switch:B", "u100"]);
  });

  it("is instant: an optimistic switch and an optimistic send both already in state render together", () => {
    // This is the whole point of a pure function: the caller doesn't await
    // anything between appending the switch and appending the send — the
    // very next render already has both, with no extra wiring.
    const messages = [reply(10)];
    const changes: ModelChangeEntry[] = [];
    changes.push(change("Azaris AI Plus", Date.now()));
    messages.push(user(Date.now() + 1));
    expect(switches(buildChatTimeline(messages, changes))).toEqual(["Azaris AI Plus"]);
  });

  it("drops a switch before the first message of a brand-new conversation", () => {
    const items = buildChatTimeline([user(100)], [change("Azaris AI Standard", 50)]);
    expect(items).toEqual([{ kind: "message", message: user(100) }]);
  });

  it("is a no-op with no changes, or with an empty message list", () => {
    expect(buildChatTimeline([user(10), user(20)], undefined)).toEqual([
      { kind: "message", message: user(10) },
      { kind: "message", message: user(20) },
    ]);
    expect(buildChatTimeline([user(10), user(20)], [])).toEqual([
      { kind: "message", message: user(10) },
      { kind: "message", message: user(20) },
    ]);
    expect(buildChatTimeline([], [change("Claude Fable 5", 5)])).toEqual([]);
  });
});
