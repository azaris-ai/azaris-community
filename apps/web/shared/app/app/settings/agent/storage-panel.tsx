"use client";

import { useState, type ReactNode } from "react";
import { File, Folder, Loader2, RefreshCw, Trash2 } from "lucide-react";

import { Button } from "@/app/_components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/app/_components/ui/dialog";
import { formatStorage, usedPercent } from "@/lib/storage-size";
import { cn } from "@/lib/utils";
import { SettingsSection } from "../section";

// Agent settings → Storage: how full the agent's disk is and what fills it,
// with a way to free space. A full disk stops every agent on it, and the
// space is mostly the agents' own work files, not caches: so the list of
// biggest folders is the real fix and Clear caches is the quick one. How
// full it is answers at once; what fills it takes a walk of the whole disk,
// so the two arrive apart.

export interface StorageDisk {
  used_bytes?: number;
  total_bytes?: number;
  avail_bytes?: number;
}

export interface StoragePanelItem {
  path: string;
  /** The path as the owner reads it. */
  display: string;
  /** Whose computer it is on. */
  agent_name: string;
  bytes: number;
  kind: "dir" | "file";
}

export interface StorageFound {
  caches_bytes: number;
  items: StoragePanelItem[];
}

export function StoragePanel({
  agentName,
  disk,
  measuring,
  agents,
  found,
  scanning,
  problem,
  onCheck,
  clearCaches,
  remove,
  ownerLines,
  children,
}: {
  agentName: string;
  disk?: StorageDisk;
  /** How full it is hasn't been answered yet. */
  measuring?: boolean;
  /** Agents on this disk, this one included. */
  agents: number;
  /** What the last walk found. */
  found?: StorageFound;
  scanning: boolean;
  /** Why the walk failed, in words for the owner. */
  problem?: string | null;
  onCheck: () => void;
  /** Both resolve to the bytes freed and throw what went wrong. */
  clearCaches: () => Promise<number>;
  remove: (item: StoragePanelItem) => Promise<number>;
  /** Name the agent under each file, where the list holds several agents'. */
  ownerLines?: boolean;
  /** More room to add, under how full the disk is. */
  children?: ReactNode;
}) {
  const [busy, setBusy] = useState<"caches" | "delete" | null>(null);
  const [freed, setFreed] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<StoragePanelItem | null>(null);

  async function free(what: "caches" | "delete", work: () => Promise<number>, done: string, fallback: string) {
    setBusy(what);
    setFreed(null);
    setError(null);
    try {
      const bytes = await work();
      setConfirm(null);
      setFreed(`${done}: freed ${formatStorage(bytes) || "0 KB"}.`);
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : fallback);
    } finally {
      setBusy(null);
    }
  }

  const pct = usedPercent(disk?.used_bytes, disk?.total_bytes);
  const others = agents - 1;
  const deleting = busy === "delete";
  return (
    <SettingsSection id="storage" title="Storage">
      <div className="space-y-5">
        <div>
          <div className="flex items-baseline justify-between gap-3">
            <p className="text-[13.5px] font-medium text-foreground">
              {pct != null ? (
                `${formatStorage(disk?.used_bytes)} of ${formatStorage(disk?.total_bytes)} used`
              ) : (
                <span className="inline-flex items-center gap-2">
                  {measuring && <Loader2 className="size-3.5 animate-spin text-muted-foreground" />}
                  Disk usage
                </span>
              )}
            </p>
            {disk?.avail_bytes != null && disk.total_bytes ? (
              <p className="text-[12px] text-muted-foreground">{formatStorage(disk.avail_bytes)} free</p>
            ) : null}
          </div>
          <div
            className="mt-2 h-2 w-full overflow-hidden rounded-full bg-muted"
            role="progressbar"
            aria-label="Disk used"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={pct ?? undefined}
          >
            <div
              className={cn(
                "h-full rounded-full transition-[width]",
                pct == null ? "bg-muted-foreground/30" : pct >= 98 ? "bg-red-500" : pct >= 90 ? "bg-amber-500" : "bg-primary",
              )}
              style={{ width: `${pct ?? 0}%` }}
            />
          </div>
          <p className="mt-2 text-[12px] text-muted-foreground">
            {others > 0
              ? `${agentName} shares this disk with ${others} other ${others === 1 ? "agent" : "agents"}. When it fills up, all of them stop replying.`
              : `When it fills up, ${agentName} stops replying.`}
          </p>
        </div>

        {children}

        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-background/40 px-3.5 py-3">
          <div className="min-w-0">
            <p className="text-[13px] font-medium text-foreground">Caches</p>
            <p className="text-[12px] text-muted-foreground">
              Downloaded packages your agents can fetch again
              {found ? `: ${formatStorage(found.caches_bytes) || "0 KB"}` : ""}.
            </p>
          </div>
          <Button
            variant="outline"
            size="sm"
            disabled={busy !== null}
            onClick={() => void free("caches", clearCaches, "Cleared caches", "Couldn't clear caches. Try again.")}
          >
            {busy === "caches" && <Loader2 className="size-3.5 animate-spin" />}
            {busy === "caches" ? "Clearing…" : "Clear caches"}
          </Button>
        </div>

        {freed && (
          <p role="status" className="text-[12px] text-emerald-600 dark:text-emerald-400">
            {freed}
          </p>
        )}
        {error && !confirm && (
          <p role="alert" className="text-[12px] text-red-500">
            {error}
          </p>
        )}

        <div>
          <div className="mb-2 flex items-center justify-between gap-3">
            <p className="text-[13px] font-medium text-foreground">Biggest files and folders</p>
            <Button variant="ghost" size="xs" disabled={scanning || busy !== null} onClick={onCheck}>
              <RefreshCw className={cn("size-3", scanning && "animate-spin")} />
              Check again
            </Button>
          </div>
          {problem ? (
            <p className="py-3 text-[12.5px] text-muted-foreground">{problem}</p>
          ) : !found ? (
            <p className="flex items-center gap-2 py-3 text-[12.5px] text-muted-foreground">
              <Loader2 className="size-3.5 animate-spin" />
              Checking what&apos;s using space. This can take up to a minute.
            </p>
          ) : found.items.length === 0 ? (
            <p className="py-3 text-[12.5px] text-muted-foreground">Nothing over 100 MB.</p>
          ) : (
            <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border">
              {found.items.map((item) => {
                const Icon = item.kind === "file" ? File : Folder;
                return (
                  <li key={item.path} className="flex items-center gap-3 px-3.5 py-2.5">
                    <Icon className="size-4 shrink-0 text-muted-foreground" />
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-mono text-[12.5px] text-foreground" title={item.display}>
                        {item.display}
                      </p>
                      {ownerLines && <p className="truncate text-[11.5px] text-muted-foreground">{item.agent_name}</p>}
                    </div>
                    <span className="shrink-0 text-[12.5px] tabular-nums text-muted-foreground">
                      {formatStorage(item.bytes)}
                    </span>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      disabled={busy !== null}
                      onClick={() => {
                        setError(null);
                        setConfirm(item);
                      }}
                      aria-label={`Delete ${item.display}`}
                      className="text-muted-foreground hover:text-red-500"
                    >
                      <Trash2 className="size-3.5" />
                    </Button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>

      <Dialog
        open={confirm !== null}
        onOpenChange={(open) => {
          if (deleting || open) return;
          setConfirm(null);
          setError(null);
        }}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Delete {confirm?.kind === "file" ? "this file" : "this folder"}?</DialogTitle>
            <DialogDescription>
              <span className="break-words font-mono text-foreground">{confirm?.display}</span> ({formatStorage(confirm?.bytes)})
              will be permanently deleted from {confirm?.agent_name}&apos;s computer. This can&apos;t be undone.
              {confirm?.kind === "dir" ? " Everything inside it goes too." : ""}
            </DialogDescription>
          </DialogHeader>
          {error && (
            <p role="alert" className="text-[12px] text-red-500">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button variant="outline" disabled={deleting} onClick={() => setConfirm(null)}>
              Cancel
            </Button>
            <Button
              disabled={deleting}
              onClick={() =>
                confirm &&
                void free("delete", () => remove(confirm), `Deleted ${confirm.display}`, "Couldn't delete it. Try again.")
              }
              className="bg-red-500 text-white hover:bg-red-400"
            >
              {deleting ? <Loader2 className="size-3.5 animate-spin" /> : <Trash2 className="size-3.5" />}
              {deleting ? "Deleting…" : "Delete"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </SettingsSection>
  );
}
