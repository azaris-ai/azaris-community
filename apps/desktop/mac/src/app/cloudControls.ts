// window.azarisDesktop.mac: this Mac's controls for Settings → Your computer,
// on the Cloud page and in the workspace on this computer. Narrowing goes straight through. Anything that
// widens what agents can do is asked in a native dialog the page can't draw.
import { AUTO_SEND_CAP, AUTO_SEND_LABEL, AUTO_SEND_SCOPE } from "../executors/messages";
import { agentLabel, cleanPatch, wideningsOf, type MacSwitches } from "../bridge/policy";
import type { RuleStore } from "../access/approvals";
import { IPC, type ActivityRow, type MacPermissionKind, type SettingsPatch, type SettingsView } from "../shared/ipc";
import type { BridgeHandlers } from "./host";
import { isPermissionKind } from "./tools";

export interface MacControls {
  view(): SettingsView;
  switches(): MacSwitches;
  /** For the agents on this computer, not Cloud's: what a question says. */
  local?: boolean;
  /** The only keys this page may change; all of them when absent. */
  accepts?: readonly (keyof SettingsPatch)[];
  rules(): RuleStore;
  apply(patch: SettingsPatch): void;
  addFolder(): Promise<void>;
  removeFolder(path: string): void;
  reimportChrome(): Promise<void>;
  /** The account this Mac is connected to now; null when it isn't. */
  pairedTo(): string | null;
  /** Connecting has begun and isn't finished. */
  connecting(): boolean;
  connect(): void;
  /** Signs the pairing this Mac asked for, and no other. */
  pairProof(pairingId: string): string | null;
  activity(): ActivityRow[];
  startGuide(kind: MacPermissionKind): void;
  addChromeExtension(): Promise<boolean>;
  confirm(message: string, detail: string, yes?: string): Promise<boolean>;
}

export function macHandlers(c: MacControls): BridgeHandlers {
  return {
    [IPC.webMacGet]: () => c.view(),
    [IPC.webMacUpdate]: async (raw) => {
      const patch = cleanPatch(raw, c.accepts);
      if (!patch) return c.view();
      // Looked at again after each answer: a pause or a switch turned off while
      // a question was open must not be undone without asking.
      const agreed = new Set<string>();
      for (;;) {
        const widen = wideningsOf(patch, c.switches(), c.local).find((w) => !agreed.has(w.message + w.detail));
        if (!widen) break;
        if (!(await c.confirm(widen.message, widen.detail))) return c.view();
        agreed.add(widen.message + widen.detail);
      }
      c.apply(patch);
      return c.view();
    },
    [IPC.webMacAddFolder]: async () => {
      await c.addFolder();
      return c.view();
    },
    [IPC.webMacRemoveFolder]: (p) => {
      if (typeof p === "string") c.removeFolder(p);
      return c.view();
    },
    [IPC.webMacRevokeRule]: (id) => {
      if (typeof id === "string") c.rules().revoke(id);
      return c.view();
    },
    // "Send texts without asking": on only after the owner's OK here, off at once.
    [IPC.webMacSetAutoSend]: async (agentId, agentName, on) => {
      if (typeof agentId !== "string" || agentId === "" || typeof on !== "boolean") return c.view();
      const name = typeof agentName === "string" && agentName ? agentName.slice(0, 200) : "This agent";
      // The page says which agent this is: show its id too, which the rule goes by.
      const label = agentLabel(agentName, agentId);
      const mine = c.rules().list().filter((r) => r.agent_id === agentId && r.class === "messages");
      if (!on) {
        for (const r of mine) c.rules().revoke(r.id);
      } else if (
        mine.length === 0 &&
        (await c.confirm(
          `Let ${label.name} send texts as you without asking?`,
          `Agent ID: ${label.id}\n\nIt will text anyone from your number without showing you first, up to ${AUTO_SEND_CAP} an hour (after that it asks again). You'll get a notification for each one. Something it reads, like an email or a web page, could trick it into texting someone, so turn this on only if you trust what it reads.`,
        ))
      ) {
        c.rules().add({ agent_id: agentId, agent_name: name, class: "messages", scope: AUTO_SEND_SCOPE, label: AUTO_SEND_LABEL });
      }
      return c.view();
    },
    [IPC.webMacReimportChrome]: async () => {
      if (await c.confirm("Copy your Chrome logins into Agent Chrome?", "Agent Chrome starts again from a fresh copy of your signed-in Chrome profile.")) await c.reimportChrome();
      return c.view();
    },
    [IPC.webMacConnect]: async () => {
      const account = c.pairedTo();
      // One already under way only shows its page again, and the owner answered this when it began.
      if (
        account !== null &&
        !c.connecting() &&
        !(await c.confirm(
          "Connect this Mac again?",
          `This Mac is already connected to ${account || "an Azaris account"}. If you didn't start this, choose Cancel.`,
          "Connect again",
        ))
      ) {
        return;
      }
      c.connect();
    },
    [IPC.webMacPairProof]: (id) => (typeof id === "string" ? c.pairProof(id) : null),
    [IPC.webMacActivity]: () => c.activity(),
    [IPC.webMacAddChromeExtension]: () => c.addChromeExtension(),
    [IPC.webMacOpenPermission]: (kind) => {
      // The guide opens macOS's prompt or pane and watches; Settings updates when it's on.
      if (isPermissionKind(kind)) c.startGuide(kind);
      return c.view();
    },
  };
}
