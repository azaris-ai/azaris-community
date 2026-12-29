// @vitest-environment jsdom
// The Memories page's list of learned facts: agents can share one record, so Forget asks "Remove for all your agents?"
// inside the row, and a delete drops the fact from every agent's cached list.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { LearnedState } from "./learned-facts";
import { queryKeys } from "./query-keys";
import { makeTestQueryClient, renderHook } from "./test/query-harness";

const fixture = vi.hoisted(() => ({ load: vi.fn(), forget: vi.fn(), failDelete: false }));

vi.mock("@/lib/memory-api", () => ({ loadLearned: fixture.load, loadMemories: vi.fn(), listLearningEvents: vi.fn(), forgetLearned: fixture.forget }));

function shared(ids: string[]): LearnedState {
  return {
    available: true,
    entitled: true,
    conclusions: ids.map((id) => ({
      id,
      content: `fact ${id}`,
      created_at: "2026-09-25T12:00:00Z",
      agent_name: "Atlas",
    })),
  };
}

fixture.load.mockImplementation(async () => shared(["f1", "f2", "f3"]));
fixture.forget.mockImplementation(async () => {
  if (fixture.failDelete) throw new Error("boom");
});

const { ConclusionList, useLearned } = await import("../app/app/memories/fact-list");

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

afterEach(() => {
  fixture.load.mockClear();
  fixture.failDelete = false;
});

describe("useLearned on a shared record", () => {
  it("drops a forgotten fact from every agent's cached list, refetching none now", async () => {
    const client = makeTestQueryClient();
    // Another agent's tab was opened earlier and holds the same record.
    client.setQueryData(queryKeys.learned("fern"), shared(["f1", "f2", "f3"]));
    const h = await renderHook((id: string) => useLearned(id), "atlas", client);
    expect(h.result.current.state?.conclusions.map((c) => c.id)).toEqual(["f1", "f2", "f3"]);
    const gets = () => fixture.load.mock.calls.length;
    const before = gets();

    await act(async () => {
      await h.result.current.remove("f2");
    });
    await h.flush();

    for (const agent of ["atlas", "fern"]) {
      const list = client.getQueryData<LearnedState>(queryKeys.learned(agent));
      expect(list?.conclusions.map((c) => c.id), agent).toEqual(["f1", "f3"]);
    }
    expect(gets()).toBe(before);
    // The other agent's copy reads again when it is next opened; this one stays.
    expect(client.getQueryState(queryKeys.learned("fern"))?.isInvalidated).toBe(true);
    expect(client.getQueryState(queryKeys.learned("atlas"))?.isInvalidated).toBe(false);
    await h.unmount();
  });

  it("brings the fact back on every agent when the delete fails", async () => {
    const client = makeTestQueryClient();
    client.setQueryData(queryKeys.learned("fern"), shared(["f1", "f2", "f3"]));
    const h = await renderHook((id: string) => useLearned(id), "atlas", client);
    fixture.failDelete = true;

    await act(async () => {
      await h.result.current.remove("f2").catch(() => {});
    });
    await h.flush();

    for (const agent of ["atlas", "fern"]) {
      const list = client.getQueryData<LearnedState>(queryKeys.learned(agent));
      expect(list?.conclusions.map((c) => c.id), agent).toEqual(["f1", "f2", "f3"]);
    }
    await h.unmount();
  });
});

describe("Forget in the shared list", () => {
  let root: Root;
  let container: HTMLDivElement;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
  });

  const button = (label: string) =>
    [...container.querySelectorAll("button")].find(
      (b) => b.getAttribute("aria-label") === label || b.textContent?.trim() === label,
    );

  it("asks once inside the row, and only Remove forgets", async () => {
    const onRemove = vi.fn(async () => {});
    await act(async () => {
      root.render(
        <QueryClientProvider client={makeTestQueryClient()}>
          <ConclusionList state={shared(["f1"])} onRemove={onRemove} />
        </QueryClientProvider>,
      );
    });

    await act(async () => button("Forget this memory")!.click());
    expect(container.textContent).toContain("Remove for all your agents?");
    expect(onRemove).not.toHaveBeenCalled();

    await act(async () => button("Cancel")!.click());
    expect(container.textContent).not.toContain("Remove for all your agents?");
    expect(onRemove).not.toHaveBeenCalled();

    await act(async () => button("Forget this memory")!.click());
    await act(async () => button("Remove")!.click());
    expect(onRemove).toHaveBeenCalledWith("f1");
  });
});
