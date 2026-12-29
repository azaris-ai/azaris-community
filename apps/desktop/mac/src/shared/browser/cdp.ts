// The seam the browser engine drives. Both the
// Chrome extension (chrome.debugger) and the profile-copy fallback (a raw CDP
// WebSocket) implement CdpSession. Pure TS: no Node, no DOM, no chrome.*.

/** One attached page target. `send` rejects on CDP errors. */
export interface CdpSession {
  // CDP responses are untyped JSON; callers narrow what they read.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  send(method: string, params?: Record<string, unknown>): Promise<any>;
  /** Subscribes to a CDP event; returns an unsubscribe function. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  on(event: string, cb: (params: any) => void): () => void;
}

/** Same codes as the tunnel's ErrorCode; kept here so shared code has no app imports. */
export type BrowserErrorCode = "denied" | "invalid" | "not_found" | "forbidden_path" | "timeout" | "internal" | "unsupported";

/** Every refusal from the engine. The app maps it 1:1 onto ToolError. */
export class BrowserError extends Error {
  constructor(
    public readonly code: BrowserErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "BrowserError";
  }
}

/** MCP content blocks, structurally identical to protocol.ts's ContentBlock. */
export type BrowserContent = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };

export const STOPPED_MESSAGE = "The owner stopped Azaris from controlling this tab.";
export const NOT_CONNECTED_MESSAGE =
  "Chrome isn't available on this Mac — ask the owner to turn on Agent Chrome in Azaris settings (Google Chrome must be installed).";
