// window.azarisDesktop.hermes: bringing a Hermes on this Mac into Azaris. The
// page runs the picker. This side reads the folder and uploads, only from a
// folder it found or the owner picked, and asks on the Mac first.
import { dialog, type BaseWindow, type OpenDialogOptions } from "electron";
import { execFile } from "node:child_process";
import os from "node:os";
import { migrateHermes } from "../hermes/migrate";
import { findHermes, looksLikeHermes, scanAgents } from "../hermes/scan";
import { IPC, type HermesFound, type HermesMigrateResult } from "../shared/ipc";
import type { BridgeHandlers } from "./host";

export interface HermesImportDeps {
  /** The Cloud address the import goes to. */
  base: string;
  appWindow(): BaseWindow | null;
  accountEmail(): string | null;
  confirm(message: string, detail: string): Promise<boolean>;
  log(msg: string): void;
}

/** A Hermes gateway runs on this Mac (pgrep exits 0 on a match). */
function gatewayRunning(): Promise<boolean> {
  return new Promise((resolve) => {
    execFile("/usr/bin/pgrep", ["-f", "hermes.*gateway"], { timeout: 5_000 }, (err) => resolve(!err));
  });
}

export function hermesHandlers(d: HermesImportDeps): BridgeHandlers {
  const home = os.homedir();
  const roots = new Set<string>();
  let running: AbortController | null = null;
  const shown = (root: string) => (root === home || root.startsWith(home + "/") ? "~" + root.slice(home.length) : root);
  const failed = (error: string): HermesMigrateResult => ({ ok: false, error, transfers: 0, failed: 0 });

  const view = async (root: string): Promise<HermesFound> => {
    const found = looksLikeHermes(root);
    if (found) roots.add(root);
    return { path: root, display: shown(root), agents: found ? scanAgents(root) : [], gatewayRunning: found && (await gatewayRunning()) };
  };

  return {
    [IPC.webHermesFind]: async () => {
      const root = findHermes(home);
      return root ? view(root) : null;
    },
    [IPC.webHermesChoose]: async () => {
      const opts: OpenDialogOptions = {
        message: "Choose the folder Hermes keeps your agents in (usually .hermes in your home folder).",
        defaultPath: home,
        properties: ["openDirectory", "showHiddenFiles"],
      };
      const win = d.appWindow();
      const res = win?.isVisible() && !win.isMinimized() ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
      const dir = res.filePaths[0];
      return res.canceled || !dir ? null : view(dir);
    },
    [IPC.webHermesMigrate]: async (code, root) => {
      if (typeof code !== "string" || !/^[A-Z0-9]{20}$/.test(code) || typeof root !== "string" || !roots.has(root)) return failed("That import can't run here.");
      const email = d.accountEmail();
      const yes = await d.confirm(
        "Import your Hermes agents into Azaris?",
        `Azaris sends the agents you pick from ${shown(root)} to the Azaris account that started this import: their personality, memories, instructions and skills. ` +
          (email ? `This Mac is connected to ${email}. ` : "") +
          "Settings, API keys, sign-ins and chat history stay on this Mac. If you didn't just start an import, choose Cancel.",
      );
      if (!yes) return failed("Cancelled on the Mac.");
      // One import at a time: starting again stops the one before.
      running?.abort();
      const run = new AbortController();
      running = run;
      try {
        return await migrateHermes({ base: d.base, code, root, signal: run.signal, log: (msg) => d.log(`hermes import: ${msg}`) });
      } catch (err) {
        return failed((err as Error).message || "The import stopped.");
      } finally {
        if (running === run) running = null;
      }
    },
  };
}
