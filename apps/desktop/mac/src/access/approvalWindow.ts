// Electron presenter for approvals.ts: one small always-on-top window per request.
import { app, BaseWindow, BrowserWindow, ipcMain } from "electron";
import { IPC, type ApprovalAnswer, type ApprovalPrompt } from "../shared/ipc";
import type { ApprovalDecision, ApprovalView, PresentedApproval, Presenter } from "./approvals";
import { createSecureWindow, isTrustedSender } from "../windows/windows";

interface Open {
  view: ApprovalView;
  win: BrowserWindow;
  resolve(d: ApprovalDecision | null): void;
}

const open = new Map<number, Open>(); // webContents id → request

let registered = false;

/** Once, whether Cloud agents, local ones or both use this Mac. */
export function registerApprovalIpc(): void {
  if (registered) return;
  registered = true;
  ipcMain.handle(IPC.approvalGet, (e): ApprovalPrompt | null => {
    if (!isTrustedSender(e)) return null;
    const o = open.get(e.sender.id);
    if (!o) return null;
    const v = o.view;
    return {
      id: v.id,
      agentName: v.agentName,
      tool: v.tool,
      ...(v.action !== undefined ? { action: v.action } : {}),
      summary: v.summary,
      ...(v.detail !== undefined ? { detail: v.detail } : {}),
      allowAlways: v.allowAlways,
      ...(v.alwaysLabel !== undefined ? { alwaysLabel: v.alwaysLabel } : {}),
      expiresAt: v.expiresAt,
    };
  });
  ipcMain.handle(IPC.approvalAnswer, (e, id: unknown, decision: unknown) => {
    if (!isTrustedSender(e)) return;
    const o = open.get(e.sender.id);
    if (!o || o.view.id !== id) return;
    if (decision !== "allow" && decision !== "allow_always" && decision !== "deny") return;
    o.resolve(decision as ApprovalAnswer);
  });
}

export const electronPresenter: Presenter = (view: ApprovalView): PresentedApproval => {
  // The detail scrolls and is never cut (approval.html), so its window can grow.
  const height = view.detail ? 460 : 250;
  const win = createSecureWindow({ page: "approval", width: 480, height, title: `${view.agentName || "Your agent"} wants to…`, alwaysOnTop: true, resizable: !!view.detail });
  win.setMinimumSize(440, 250);
  const wcId = win.webContents.id;
  let resolveAnswer!: (d: ApprovalDecision | null) => void;
  const answer = new Promise<ApprovalDecision | null>((r) => (resolveAnswer = r));
  open.set(wcId, { view, win, resolve: resolveAnswer });
  // The owner may be in another app: bounce the Dock icon until they look.
  if (!BaseWindow.getFocusedWindow()) app.dock?.bounce("critical");
  win.on("closed", () => {
    open.delete(wcId);
    resolveAnswer(null);
  });
  return {
    answer,
    close: () => {
      open.delete(wcId);
      if (!win.isDestroyed()) win.close();
    },
  };
};
