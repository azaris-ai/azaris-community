// Narrow, sandboxed preload: only the calls in shared/ipc.ts, no raw ipcRenderer.
import { contextBridge, ipcRenderer } from "electron";
import { IPC, type ActivityRow, type ApprovalAnswer, type ApprovalChoice, type AzarisBridge, type ConsoleEvent, type OverlayView, type PairingView, type PermissionGuideView, type SettingsPatch, type SettingsView } from "../shared/ipc";

const bridge: AzarisBridge = {
  pairing: {
    get: () => ipcRenderer.invoke(IPC.pairingGet),
    onUpdate: (cb) => {
      ipcRenderer.on(IPC.pairingUpdate, (_e, v: PairingView) => cb(v));
    },
    openBrowser: () => ipcRenderer.invoke(IPC.pairingOpenBrowser),
    cancel: () => ipcRenderer.invoke(IPC.pairingCancel),
  },
  activity: {
    list: () => ipcRenderer.invoke(IPC.activityList),
    onAppend: (cb) => {
      ipcRenderer.on(IPC.activityAppend, (_e, row: ActivityRow) => cb(row));
    },
  },
  approval: {
    get: () => ipcRenderer.invoke(IPC.approvalGet),
    answer: (id: string, decision: ApprovalAnswer) => ipcRenderer.invoke(IPC.approvalAnswer, id, decision),
  },
  settings: {
    get: () => ipcRenderer.invoke(IPC.settingsGet),
    onChange: (cb) => {
      ipcRenderer.on(IPC.settingsChanged, (_e, v: SettingsView) => cb(v));
    },
    update: (patch: SettingsPatch) => ipcRenderer.invoke(IPC.settingsUpdate, patch),
    addFolder: () => ipcRenderer.invoke(IPC.settingsAddFolder),
    removeFolder: (p: string) => ipcRenderer.invoke(IPC.settingsRemoveFolder, p),
    revokeRule: (id: string) => ipcRenderer.invoke(IPC.settingsRevokeRule, id),
    disconnect: () => ipcRenderer.invoke(IPC.settingsDisconnect),
    connect: () => ipcRenderer.invoke(IPC.settingsConnect),
    openActivity: () => ipcRenderer.invoke(IPC.settingsOpenActivity),
    reimportChrome: () => ipcRenderer.invoke(IPC.settingsReimportChrome),
  },
  console: {
    status: () => ipcRenderer.invoke(IPC.consoleStatus),
    agents: () => ipcRenderer.invoke(IPC.consoleAgents),
    send: (chatId: string, agentId: string, input: string, sessionId: string) => ipcRenderer.invoke(IPC.consoleSend, chatId, agentId, input, sessionId),
    onEvent: (cb) => {
      ipcRenderer.on(IPC.consoleEvent, (_e, ev: ConsoleEvent) => cb(ev));
    },
    approve: (agentId: string, runId: string, choice: ApprovalChoice) => ipcRenderer.invoke(IPC.consoleApprove, agentId, runId, choice),
    stop: (agentId: string, runId: string) => ipcRenderer.invoke(IPC.consoleStop, agentId, runId),
  },
  overlay: {
    get: () => ipcRenderer.invoke(IPC.overlayGet),
    onUpdate: (cb) => {
      ipcRenderer.on(IPC.overlayUpdate, (_e, v: OverlayView) => cb(v));
    },
    pause: () => ipcRenderer.invoke(IPC.overlayPause),
  },
  permission: {
    get: () => ipcRenderer.invoke(IPC.permissionGet),
    onUpdate: (cb) => {
      ipcRenderer.on(IPC.permissionUpdate, (_e, v: PermissionGuideView) => cb(v));
    },
    drag: () => ipcRenderer.send(IPC.permissionDrag),
    restart: () => ipcRenderer.invoke(IPC.permissionRestart),
    close: () => ipcRenderer.invoke(IPC.permissionClose),
    next: () => ipcRenderer.invoke(IPC.permissionNext),
  },
};

contextBridge.exposeInMainWorld("azaris", bridge);
