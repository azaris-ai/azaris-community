// Sharing a folder with the agents. The folder picker is the owner's own choice,
// so it needs no further question unless it opens far more than a folder.
import { BaseWindow, dialog, type MessageBoxOptions, type OpenDialogOptions } from "electron";
import { realpathSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { samePath } from "../access/paths";
import { rootDisplay, rootRefusal } from "../access/settings";
import { rootPath } from "../executors/files";

const CI = process.platform === "darwin";

export function isExistingDir(root: string): boolean {
  try {
    const lex = rootPath(root, os.homedir());
    return lex !== null && statSync(lex).isDirectory();
  } catch {
    return false;
  }
}

/** The folder to add, why not, or null when the owner backed out. */
export async function chooseFolder(roots: readonly string[]): Promise<{ add: string } | { refused: string } | null> {
  const home = os.homedir();
  const opts: OpenDialogOptions = {
    title: "Share a folder with Azaris",
    buttonLabel: "Share",
    defaultPath: home,
    properties: ["openDirectory", "createDirectory"],
  };
  const parent = BaseWindow.getFocusedWindow();
  const res = parent ? await dialog.showOpenDialog(parent, opts) : await dialog.showOpenDialog(opts);
  const picked = res.filePaths[0];
  if (res.canceled || !picked) return null;
  let real: string;
  let realHome: string;
  try {
    real = realpathSync(picked);
    realHome = realpathSync(home);
  } catch {
    return { refused: "That folder couldn't be opened." };
  }
  const refusal = rootRefusal(real, realHome, CI) ?? rootRefusal(path.resolve(picked), home, CI);
  if (refusal) return { refused: refusal };
  // The whole disk or the whole home folder: say what that opens before sharing it.
  const wholeDisk = real === path.parse(real).root;
  if (wholeDisk || samePath(real, realHome, CI)) {
    const confirm: MessageBoxOptions = {
      type: "warning",
      message: wholeDisk ? "Share everything on this Mac?" : "Share your whole home folder?",
      detail:
        "Your agents will be able to read any file in it without asking, and to send what they read to their chats. " +
        "Azaris still keeps out your passwords and app data (~/Library, apart from iCloud Drive and other cloud drives), the hidden settings files in your home folder, the same files in other users' folders and in backups, macOS system files, and keys and .env files. " +
        "Every change to a file still asks you first.",
      buttons: ["Share", "Cancel"],
      defaultId: 1,
      cancelId: 1,
    };
    const answer = parent && !parent.isDestroyed() ? await dialog.showMessageBox(parent, confirm) : await dialog.showMessageBox(confirm);
    if (answer.response !== 0) return null;
  }
  // Stored as picked (a symlinked ~/Dropbox stays ~/Dropbox). Access checks
  // follow real paths. The disk is "/" however it was picked: from the sidebar
  // it can come back as a link under /Volumes.
  const display = wholeDisk ? real : rootDisplay(path.resolve(picked), home, CI);
  const already = roots.some((r) => {
    const lex = rootPath(r, home);
    if (lex === null) return false;
    let there = lex;
    try {
      there = realpathSync(lex);
    } catch {
      /* gone since: compare as written */
    }
    return samePath(there, real, CI);
  });
  return already ? { refused: `${display} is already shared.` } : { add: display };
}
