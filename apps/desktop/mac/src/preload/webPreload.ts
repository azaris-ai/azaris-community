// The Cloud window's preload. The page is remote, so this exposes one small
// API (window.azarisDesktop, shared/ipc.ts), only on Cloud's own address and
// only in the top frame (preloads don't run in subframes). A sign-in or
// checkout page the window passes through gets nothing.
//
// Main says which keys this page gets each time it loads. Before the owner has
// turned Mac access on that is updates, notifications, place and the offer. Every
// call is checked again in main.
import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";
import { IPC, type AzarisDesktopBridge, type SettingsPatch, type WebNotification } from "../shared/ipc";

const arg = (name: string): string => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? "";
const origin = arg("azaris-web-origin");

// The preload's tsconfig has no DOM lib; location is the page's.
const pageOrigin = (globalThis as unknown as { location?: { origin?: string } }).location?.origin;

/** Subscribes, and returns the unsubscribe: a page that opens Settings twice must not leave a listener behind. */
function on<T>(channel: string, cb: (value: T) => void): () => void {
  const listener = (_e: IpcRendererEvent, value: T) => cb(value);
  ipcRenderer.on(channel, listener);
  return () => void ipcRenderer.removeListener(channel, listener);
}

const keys: Omit<Required<AzarisDesktopBridge>, "version"> = {
  updates: {
    get: () => ipcRenderer.invoke(IPC.webUpdateGet),
    onChange: (cb) => on(IPC.webUpdateChanged, cb),
    install: () => ipcRenderer.invoke(IPC.webUpdateInstall),
    channel: () => ipcRenderer.invoke(IPC.webUpdateChannel),
    onChannel: (cb) => on(IPC.webUpdateChannelChanged, cb),
    setNightly: (on: boolean) => ipcRenderer.invoke(IPC.webUpdateNightly, on),
  },
  notifications: {
    show: (n: WebNotification) => ipcRenderer.invoke(IPC.webNotifyShow, n),
    onClick: (cb) => on(IPC.webNotifyClick, cb),
    setBadge: (count: number) => ipcRenderer.invoke(IPC.webNotifyBadge, count),
  },
  offer: {
    get: () => ipcRenderer.invoke(IPC.webOfferGet),
    accept: () => ipcRenderer.invoke(IPC.webOfferAccept),
  },
  place: {
    computer: () => ipcRenderer.invoke(IPC.webPlaceComputer),
  },
  hosting: {
    get: () => ipcRenderer.invoke(IPC.webHostingGet),
    install: () => ipcRenderer.invoke(IPC.webHostingInstall),
    openLoginItems: () => ipcRenderer.invoke(IPC.webHostingOpenLoginItems),
    identity: () => ipcRenderer.invoke(IPC.webHostingIdentity),
    pair: (hostId: string, tunnelUrl: string) => ipcRenderer.invoke(IPC.webHostingPair, hostId, tunnelUrl),
    prepare: (image: string) => ipcRenderer.invoke(IPC.webHostingPrepare, image),
    uninstall: () => ipcRenderer.invoke(IPC.webHostingUninstall),
  },
  hermes: {
    find: () => ipcRenderer.invoke(IPC.webHermesFind),
    choose: () => ipcRenderer.invoke(IPC.webHermesChoose),
    migrate: (code: string, path: string) => ipcRenderer.invoke(IPC.webHermesMigrate, code, path),
  },
  mac: {
    get: () => ipcRenderer.invoke(IPC.webMacGet),
    onChange: (cb) => on(IPC.webMacChanged, cb),
    update: (patch: SettingsPatch) => ipcRenderer.invoke(IPC.webMacUpdate, patch),
    addFolder: () => ipcRenderer.invoke(IPC.webMacAddFolder),
    removeFolder: (p) => ipcRenderer.invoke(IPC.webMacRemoveFolder, p),
    revokeRule: (id) => ipcRenderer.invoke(IPC.webMacRevokeRule, id),
    reimportChrome: () => ipcRenderer.invoke(IPC.webMacReimportChrome),
    setAutoSend: (agentId, agentName, enabled) => ipcRenderer.invoke(IPC.webMacSetAutoSend, agentId, agentName, enabled),
    connect: () => ipcRenderer.invoke(IPC.webMacConnect),
    pairProof: (pairingId) => ipcRenderer.invoke(IPC.webMacPairProof, pairingId),
    activity: () => ipcRenderer.invoke(IPC.webMacActivity),
    openPermission: (kind) => ipcRenderer.invoke(IPC.webMacOpenPermission, kind),
    addChromeExtension: () => ipcRenderer.invoke(IPC.webMacAddChromeExtension),
  },
};

if (origin && pageOrigin === origin) {
  const groups: unknown = ipcRenderer.sendSync(IPC.webBridgeGroups);
  if (Array.isArray(groups)) {
    const given = Object.fromEntries(Object.entries(keys).filter(([key]) => groups.includes(key)));
    contextBridge.exposeInMainWorld("azarisDesktop", { version: arg("azaris-app-version"), ...given });
  }
}
