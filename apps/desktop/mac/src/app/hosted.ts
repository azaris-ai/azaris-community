// Running agents on this Mac. Only an official build has any of this: it talks
// to the azarisd service that ships inside that build, and registers the login
// agent that keeps the app open for it.
import { app, dialog, Notification, safeStorage, shell } from "electron";
import { existsSync } from "node:fs";
import os from "node:os";
import { getDeviceInfo } from "../access/deviceInfo";
import type { BrowserService, ToolExecutor } from "../access/toolContext";
import { createHostChrome, type HostChrome } from "../browser/hostChrome";
import { createConsoleService, type ConsoleService } from "../hosting/console";
import { daemonStatus, unregisterDaemon } from "../hosting/daemonService";
import { HOST_SOCKET } from "../hosting/hostClient";
import { createHostingService, type HostingService } from "../hosting/hosting";
import { HOST_INSTALL_TOOL, hostInstallExecutor } from "../hosting/installExecutor";
import { keepingOpen, keepOpen, stopKeepingOpen, type KeepOpenItems } from "../hosting/keepOpen";
import { createMacShell, type MacShell } from "../hosting/macShell";
import { createShellKeyLink, type ShellKeyLink } from "../hosting/shellKey";
import { osascriptAsAdmin, uninstallHosting } from "../hosting/uninstall";
import { IPC } from "../shared/ipc";
import type { BridgeHandlers } from "./host";

export interface HostedAgentsDeps {
  packaged: boolean;
  version: string;
  folder: string;
  helperPath: string;
  browser(): BrowserService | null;
  /** Agents may use a Chrome on this Mac: not paused, and Websites is on. */
  chromeAllowed(): boolean;
  everydayChrome(): boolean;
  /** The Terminal switch, while the owner hasn't paused. */
  terminalAllowed(): boolean;
  confirm(message: string, detail: string, yes: string): Promise<boolean>;
  log(msg: string): void;
}

export const loginItems = (): KeepOpenItems => app as unknown as KeepOpenItems;

export type HostedAgents = ReturnType<typeof createHostedAgents>;

export function createHostedAgents(d: HostedAgentsDeps) {
  let consoleSvc: ConsoleService | null = null;
  let hostingSvc: HostingService | null = null;
  let hostChrome: HostChrome | null = null;
  let macShell: MacShell | null = null;
  let links: ShellKeyLink[] = [];

  const available = () => existsSync(HOST_SOCKET);
  const consoleService = () => (consoleSvc ??= createConsoleService({ socketPath: HOST_SOCKET }));
  const hosting = (): HostingService =>
    (hostingSvc ??= createHostingService({
      app,
      socketPath: HOST_SOCKET,
      openURL: (url) => shell.openExternal(url),
      deviceInfo: getDeviceInfo,
    }));

  /**
   * Opens Agent Chrome's relay and live view once this Mac hosts agents (the
   * service is installed). Agent Chrome itself opens when an agent first
   * browses, or when the owner opens the live view.
   */
  function begin(): void {
    if (hostChrome || !available()) return;
    // Agents run on this Mac: keep the app open, at login and after a crash.
    if (d.packaged) keepOpen(loginItems(), d.log);
    const parts = d.browser()?.hosting;
    const chrome = createHostChrome({
      userDataDir: d.folder,
      home: os.homedir(),
      log: (msg) => d.log(`agent chrome: ${msg}`),
      crypto: safeStorage,
      allowed: d.chromeAllowed,
      ...(parts ? { everyday: { enabled: d.everydayChrome, backend: parts.rawCdp }, agents: parts.agentChromes } : {}),
    });
    hostChrome = chrome;
    void chrome.start();
    // The web Terminal tab of an agent on this Mac: the owner's own shell,
    // while Terminal is on.
    const sh = createMacShell({
      helperPath: d.helperPath,
      enabled: d.terminalAllowed,
      log: d.log,
      opened: () => {
        if (Notification.isSupported()) {
          new Notification({ title: "Terminal opened on this Mac", body: "From the Terminal tab in Azaris. Turn Terminal off in Settings → Your computer to stop it." }).show();
        }
      },
    });
    macShell = sh;
    void sh.start();
    // The service adds this launch's keys to the requests it passes on. Agents
    // in the VM can reach these ports but not the service, so not the keys.
    links = [
      createShellKeyLink({ socketPath: HOST_SOCKET, key: chrome.viewKey(), verb: "view.key", log: d.log }),
      createShellKeyLink({ socketPath: HOST_SOCKET, key: sh.key(), log: d.log }),
    ];
  }

  async function uninstall() {
    const r = await dialog.showMessageBox({
      type: "warning",
      buttons: ["Remove", "Cancel"],
      defaultId: 1,
      cancelId: 1,
      message: "Remove the agents' VM from this Mac?",
      detail: "This stops the Azaris service on this Mac and deletes its VM, with everything still in it. Agents you moved to the cloud keep running there. The Azaris app stays installed.",
    });
    if (r.response !== 0) return { ok: false, cancelled: true, error: "Cancelled: nothing was removed from this Mac." };
    hostingSvc?.close();
    hostingSvc = null;
    const res = await uninstallHosting({
      unregisterDaemon: () => unregisterDaemon(app),
      daemonStatus: () => daemonStatus(app),
      runAsAdmin: osascriptAsAdmin,
      stopKeepingOpen: () => {
        if (keepingOpen(loginItems())) stopKeepingOpen(loginItems(), false);
      },
      log: d.log,
    });
    if (res.ok) {
      for (const link of links) link.stop();
      links = [];
      await hostChrome?.stop();
      hostChrome = null;
      await macShell?.stop();
      macShell = null;
    }
    return res;
  }

  // The page can't move a Mac that already runs agents to another account on
  // its own. It retries by itself for a few seconds: a no covers those.
  let saidNoUntil = 0;
  async function pair(hostId: string, tunnelUrl: string) {
    const current = await hosting().pairedTo();
    const replace = current !== null && current !== hostId;
    if (replace && Date.now() < saidNoUntil) throw new Error("Cancelled on the Mac.");
    if (
      replace &&
      !(await d.confirm(
        "Set up this Mac again to run agents?",
        "This Mac already runs agents for an Azaris account. If you continue, the account open in Azaris now takes over, and the agents already on this Mac go offline. If you didn't start this, choose Cancel.",
        "Continue",
      ))
    ) {
      saidNoUntil = Date.now() + 30_000;
      throw new Error("Cancelled on the Mac.");
    }
    return hosting().pair(hostId, tunnelUrl, replace);
  }

  const executors: Record<string, ToolExecutor> = { [HOST_INSTALL_TOOL]: hostInstallExecutor((bundle) => consoleService().install(bundle)) };

  return {
    /** The service is installed on this Mac. */
    available,
    executors,
    begin,
    /** An update to this app replaced the service's program too: move the running one onto it. Its agents keep running. */
    updated(): void {
      if (d.packaged && available()) void hosting().restartIfStale(d.version);
    },
    /** window.azarisDesktop.hosting. macOS itself asks the owner to approve the service. */
    handlers: {
      [IPC.webHostingGet]: async () => {
        const v = await hosting().get();
        if (v.daemon === "enabled") begin();
        if (v.reachable) for (const link of links) link.kick();
        return v;
      },
      [IPC.webHostingInstall]: () => hosting().install(),
      [IPC.webHostingOpenLoginItems]: () => hosting().openLoginItems(),
      [IPC.webHostingIdentity]: () => hosting().identity(),
      [IPC.webHostingPair]: (hostId, tunnelUrl) => pair(String(hostId), String(tunnelUrl)),
      [IPC.webHostingPrepare]: (image) => hosting().prepare(String(image)),
      [IPC.webHostingUninstall]: uninstall,
    } satisfies BridgeHandlers,
    refresh: () => hostChrome?.refresh(),
    closeTerminals: () => macShell?.closeSessions(),
    terminals: () => macShell?.sessions() ?? 0,
    liveViews: () => hostChrome?.liveViews() ?? 0,
    lastActivity: () => hostChrome?.lastActivity() ?? 0,
    stop(): void {
      for (const link of links) link.stop();
      links = [];
      consoleSvc?.close();
      hostingSvc?.close();
      void hostChrome?.stop();
      void macShell?.stop();
    },
  };
}
