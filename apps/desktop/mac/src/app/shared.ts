// What Cloud agents (createMacAccess.ts) and local ones (../local) share when
// both are on. There is only one banner while an agent has the screen, and one
// walk through macOS permissions.
import type { ActivityEntry } from "../access/activity";
import { createPermissionGuide, type PermissionGuide, type PermissionGuideDeps } from "../access/permissionGuide";
import { createScreenOverlay, type ScreenOverlay } from "../access/screenOverlay";
import type { ActivityRow } from "../shared/ipc";
import type { Page } from "../windows/windows";
import type { WindowRole } from "./host";

export const ROLES: Record<Page, WindowRole> = {
  approval: "approval",
  pairing: "pairing",
  overlay: "overlay",
  marker: "overlay",
  permission: "guide",
  activity: "panel",
  settings: "panel",
  console: "panel",
};

export function activityRow(e: ActivityEntry): ActivityRow {
  return {
    ts: e.ts,
    agent_name: e.agent_name,
    tool: e.tool,
    args: e.args,
    outcome: e.outcome,
    ...(e.message !== undefined ? { message: e.message } : {}),
    ...(e.decision !== undefined ? { decision: e.decision } : {}),
    duration_ms: e.duration_ms,
  };
}

let asking = 0;

/** Questions on the screen now, from either side. */
export const approvalsOpen = (): number => asking;

export async function whileAsking<T>(ask: () => Promise<T>): Promise<T> {
  asking++;
  try {
    return await ask();
  } finally {
    asking--;
  }
}

let overlay: ScreenOverlay | null = null;
const pausing = new Set<() => void>();

/** Pause on the banner stops everyone's agents. */
export function sharedOverlay(onPause: () => void): ScreenOverlay {
  pausing.add(onPause);
  return (overlay ??= createScreenOverlay(() => pausing.forEach((pause) => pause())));
}

let guide: PermissionGuide | null = null;
const changing = new Set<() => void>();

/** What macOS allows is the app's, so either side's check says the same. */
export function sharedGuide(d: PermissionGuideDeps): PermissionGuide {
  changing.add(d.changed);
  return (guide ??= createPermissionGuide({ ...d, changed: () => changing.forEach((changed) => changed()) }));
}
