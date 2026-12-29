"use client";

import { useState } from "react";
import { createPortal } from "react-dom";
import { Loader2, Trash2, Users } from "lucide-react";

import { useToast } from "@/app/_components/toast";
import { Button } from "@/app/_components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/app/_components/ui/dialog";
import {
  apiErrorMessage,
  removeSkill,
  shareSkill,
  unshareSkill,
} from "@/lib/agent-files";
import { summarizeFanOut, type SkillEntry } from "@/lib/agent-skills";
import { bundledSkillsReturn } from "@/lib/file-notes";
import { OriginMark } from "./skills-browser";

type Confirm = "remove" | "unshare" | null;

// SkillActions is the strip above a skill's file: one sentence on where the
// skill came from, and the verbs that change that. Share and remove are the
// only actions a skill needs; both say exactly what will happen.
export function SkillActions({
  agentId,
  agentName,
  skill,
  canShare,
  canManage = true,
  onChanged,
}: {
  agentId: string;
  agentName: string;
  skill: SkillEntry;
  /** There are other agents to share it with. */
  canShare: boolean;
  canManage?: boolean;
  onChanged: () => void;
}) {
  const toast = useToast();
  const [busy, setBusy] = useState<"share" | "remove" | "unshare" | null>(null);
  const [confirm, setConfirm] = useState<Confirm>(null);

  async function share() {
    setBusy("share");
    try {
      const res = await shareSkill(agentId, skill.manifest.display_path);
      toast({
        title: `Shared ${skill.slug} with all your agents`,
        description: summarizeFanOut("Shared with", res.results),
      });
      onChanged();
    } catch (err) {
      toast({
        title: `Couldn't share ${skill.slug}`,
        description: apiErrorMessage(err, "Try again in a moment."),
      });
    } finally {
      setBusy(null);
    }
  }

  async function remove() {
    setBusy("remove");
    try {
      const res = await removeSkill(agentId, skill.manifest.display_path);
      const later = res.status === "queued";
      toast({
        title: `Removed ${skill.slug} from ${agentName}`,
        description: later
          ? `${agentName} is asleep, so it loses the skill at its next start.`
          : skill.origin === "shared"
            ? "It stays shared with your other agents. Add it back any time."
            : skill.origin === "bundled" && bundledSkillsReturn
              ? "Add it back any time."
              : "It won't come back on its own.",
      });
      setConfirm(null);
      onChanged();
    } catch (err) {
      toast({
        title: `Couldn't remove ${skill.slug}`,
        description: apiErrorMessage(err, "Try again in a moment."),
      });
    } finally {
      setBusy(null);
    }
  }

  async function unshare() {
    setBusy("unshare");
    try {
      const res = await unshareSkill(agentId, skill.slug, skill.dir);
      toast({
        title: `${skill.slug} now lives only on ${agentName}`,
        description: summarizeFanOut("Removed from", res.results),
      });
      setConfirm(null);
      onChanged();
    } catch (err) {
      toast({
        title: `Couldn't change ${skill.slug}`,
        description: apiErrorMessage(err, "Try again in a moment."),
      });
    } finally {
      setBusy(null);
    }
  }

  const sentence = skill.managed
    ? "Built by the Documents tab from your uploads."
    : skill.origin === "shared"
      ? "Shared with all your agents. An edit here reaches every one of them."
      : skill.origin === "bundled"
        ? "Included with every Azaris agent."
        : skill.origin === "template"
          ? "Came with this agent's template. It updates with the template, so it can't be edited here."
          : `Only on ${agentName}.`;

  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-border bg-muted/10 px-4 py-2">
      <p className="flex min-w-0 flex-1 items-center gap-2 text-[12px] text-muted-foreground">
        <OriginMark origin={skill.origin} />
        <span className="truncate">{sentence}</span>
      </p>
      {canManage && !skill.managed && skill.origin !== "template" && (
        <div className="flex shrink-0 items-center gap-1.5">
          {skill.origin === "local" && canShare && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={busy !== null}
              onClick={() => void share()}
            >
              {busy === "share" ? (
                <Loader2 className="size-3.5 animate-spin" />
              ) : (
                <Users className="size-3.5" />
              )}
              Share with all agents
            </Button>
          )}
          {skill.origin === "shared" && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={busy !== null}
              onClick={() => setConfirm("unshare")}
            >
              Keep only on {agentName}
            </Button>
          )}
          <Button
            type="button"
            variant="destructive"
            size="sm"
            disabled={busy !== null}
            onClick={() => setConfirm("remove")}
          >
            <Trash2 className="size-3.5" />
            Remove from {agentName}
          </Button>
        </div>
      )}

      {/* The page is a container, which some browsers keep a fixed box inside. */}
      {confirm !== null && createPortal(<div className="tw"><Dialog open onOpenChange={(open) => !open && setConfirm(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {confirm === "unshare"
                ? `Keep ${skill.slug} only on ${agentName}?`
                : `Remove ${skill.slug} from ${agentName}?`}
            </DialogTitle>
            <DialogDescription>
              {confirm === "unshare"
                ? "Your other agents lose their copy. Agents that are asleep lose it when they next start. This agent keeps the skill as its own."
                : skill.origin === "shared"
                  ? `${agentName} stops using it. The skill stays shared with your other agents, and you can add it back here later.`
                  : skill.origin === "bundled"
                    ? `${agentName} stops using this Azaris skill. It won't come back on its own; ${bundledSkillsReturn ? "you can add it back here later" : "ask us if you want it again"}.`
                    : `Deletes the skill folder from ${agentName}. This can't be undone.`}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={busy !== null}
              onClick={() => setConfirm(null)}
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant={confirm === "unshare" ? "default" : "destructive"}
              size="sm"
              disabled={busy !== null}
              onClick={() => void (confirm === "unshare" ? unshare() : remove())}
            >
              {busy !== null && <Loader2 className="size-3.5 animate-spin" />}
              {confirm === "unshare" ? "Keep only here" : "Remove"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog></div>, document.body)}
    </div>
  );
}
