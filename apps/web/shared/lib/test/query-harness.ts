// Test harness for hooks that read the query cache. Vitest runs without
// testing-library here: a Probe component renders the hook under a QueryClientProvider through
// react-dom's createRoot inside act(). Use with `// @vitest-environment jsdom`.
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

export function makeTestQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity, refetchOnWindowFocus: false } },
  });
}

export interface HookHandle<P, R> {
  /** The hook's latest return value. */
  result: { current: R };
  client: QueryClient;
  rerender: (props: P) => Promise<void>;
  /** Let pending fetches and effects settle. */
  flush: () => Promise<void>;
  unmount: () => Promise<void>;
}

export async function renderHook<P, R>(
  useHook: (props: P) => R,
  props: P,
  client: QueryClient = makeTestQueryClient(),
): Promise<HookHandle<P, R>> {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const result = { current: undefined as unknown as R };
  let currentProps = props;
  function Probe({ p }: { p: P }) {
    result.current = useHook(p);
    return null;
  }
  const container = document.createElement("div");
  document.body.append(container);
  const root: Root = createRoot(container);
  const render = async () => {
    await act(async () => {
      root.render(
        React.createElement(
          QueryClientProvider,
          { client },
          React.createElement(Probe, { p: currentProps }),
        ),
      );
    });
  };
  const flush = async () => {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  };
  await render();
  await flush();
  return {
    result,
    client,
    rerender: async (p) => {
      currentProps = p;
      await render();
      await flush();
    },
    flush,
    unmount: async () => {
      await act(async () => root.unmount());
      container.remove();
    },
  };
}
