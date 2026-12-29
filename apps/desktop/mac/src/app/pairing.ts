// Connecting this Mac to the owner's Azaris account: a key made here, a code to
// compare, and an approval on the account's own page in the Cloud window.
import { fingerprint, generateDeviceKeys, newPkce, pairProof, publicKeySpkiBase64, type DeviceKeys } from "../access/deviceIdentity";
import type { DeviceInfo } from "../access/deviceInfo";
import { gatewayAllowed, type CloudOrigins } from "../access/origins";
import { approveUrlFor, PairingError, pollExchange, startPairing, type FetchLike, type PairedDevice } from "../access/pairing";
import type { PairingView } from "../shared/ipc";

export interface PairingDeps {
  origins: CloudOrigins;
  packaged: boolean;
  version: string;
  device(): DeviceInfo;
  /** Opens the approval page in the Cloud window. */
  show(url: string): void;
  /** Approved on the account. False when the owner then said no on this Mac. */
  paired(device: PairedDevice, keys: DeviceKeys): Promise<boolean>;
  /** The owner kept their other Mac. */
  declined(): void;
  changed(view: PairingView | null): void;
  fetch?: FetchLike;
}

export function createPairing(d: PairingDeps) {
  const doFetch = d.fetch ?? (fetch as unknown as FetchLike);
  let session: { abort: AbortController; view: PairingView; approveUrl: string | null; prove: ((id: string) => string | null) | null } | null = null;
  // The approval page, opened again once the owner has signed in.
  let resume: string | null = null;

  const set = (view: Partial<PairingView>) => {
    if (!session) return;
    session.view = { ...session.view, ...view };
    d.changed(session.view);
  };

  async function begin(): Promise<void> {
    if (session) {
      if (session.approveUrl) d.show(session.approveUrl);
      return;
    }
    const keys = generateDeviceKeys();
    const pkce = newPkce();
    const mine = { abort: new AbortController(), view: { status: "starting", fingerprint: fingerprint(keys.publicKey) } as PairingView, approveUrl: null as string | null, prove: null as ((id: string) => string | null) | null };
    session = mine;
    d.changed(mine.view);
    const gone = () => mine.abort.signal.aborted;
    try {
      const device = d.device();
      const start = await startPairing(doFetch, d.origins.api, {
        public_key: publicKeySpkiBase64(keys.publicKey),
        code_challenge: pkce.challenge,
        name: device.name,
        model: device.model,
        os: device.os,
        app_version: d.version,
      });
      if (gone()) return;
      mine.prove = (id) => (id === start.pairing_id ? pairProof(keys.privateKey, id) : null);
      mine.approveUrl = resume = approveUrlFor(start, d.origins.web);
      set({ status: "waiting", userCode: start.user_code });
      d.show(mine.approveUrl);

      // The server answers 410 when the code expires. This cap only guards
      // against one that never does. It isn't taken from expires_at, so a Mac
      // whose clock is wrong can't stop early.
      const outcome = await pollExchange(doFetch, d.origins.api, start.pairing_id, pkce.verifier, {
        deadline: Date.now() + 11 * 60_000,
        signal: mine.abort.signal,
        gatewayAllowed: (url) => gatewayAllowed(url, d.packaged),
      });
      if (gone()) return;
      switch (outcome.kind) {
        case "paired":
          resume = null;
          if (await d.paired(outcome.device, keys)) set({ status: "paired", accountEmail: outcome.device.account_email });
          else set({ status: "denied", message: "You chose not to connect this Mac to that account." });
          break;
        case "denied":
          d.declined();
          set({ status: "denied", message: "The request was declined on azaris.ai." });
          break;
        case "expired":
        case "timeout":
          set({ status: "expired", message: "The code expired. Close this window and try again." });
          break;
        case "bad_verifier":
          set({ status: "error", message: "Azaris rejected this pairing attempt. Try again." });
          break;
        case "cancelled":
          break;
      }
    } catch (err) {
      if (gone()) return;
      console.warn(`pairing failed: ${(err as Error).message}`);
      set({ status: "error", message: err instanceof PairingError ? err.message : "Couldn't reach Azaris. Check your connection and try again." });
    } finally {
      resume = null;
      if (session === mine) session = null;
      d.changed(null);
    }
  }

  return {
    begin,
    view: (): PairingView => session?.view ?? { status: "starting" },
    active: () => session !== null,
    /**
     * Signs the request this app is waiting on, for the approval page. Null for
     * any other: the page can be open on one somebody sent the owner.
     */
    prove: (id: string): string | null => session?.prove?.(id) ?? null,
    showApproval(): void {
      if (session?.approveUrl) d.show(session.approveUrl);
    },
    cancel(): void {
      session?.abort.abort();
    },
    /**
     * Signing in on the way to the approval page ends on /app. Take the owner
     * back to the page once.
     */
    arrived(url: string): void {
      if (!resume) return;
      try {
        const u = new URL(url);
        if (u.origin !== d.origins.web || u.pathname !== "/app") return;
      } catch {
        return;
      }
      const target = resume;
      resume = null;
      d.show(target);
    },
  };
}
