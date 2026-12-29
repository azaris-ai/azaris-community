import type { AzarisBridge } from "../shared/ipc";

declare global {
  interface Window {
    azaris: AzarisBridge;
  }
}
export {};
