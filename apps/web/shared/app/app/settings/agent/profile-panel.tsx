"use client";

import { useState, type FormEvent, type ReactNode } from "react";
import { Loader2 } from "lucide-react";

import {
  AvatarPicker,
  avatarChosen,
  avatarDraftFrom,
  sameAvatar,
  type AvatarDraft,
} from "@/app/_components/shell2/avatar-picker";
import { useToast } from "@/app/_components/toast";
import { Button } from "@/app/_components/ui/button";
import { cn } from "@/lib/utils";
import { SettingsSection } from "../section";

// The agent's profile: avatar, name, badge (the main agent's is fixed) and
// its job. The job is read-only: it rules every conversation, and a line
// typed once in a box is forgotten and never found again. The owner changes
// it by telling the agent, which saves it; Clear empties it.

export interface ProfileAgent {
  id: string;
  name: string;
  label?: string;
  color?: string;
  emoji?: string;
  avatar_key?: string;
  job?: string;
}

/** What Save asks for, whole, and which parts of it are new. */
export interface ProfileChange {
  name: string;
  label: string;
  avatar: AvatarDraft;
  changed: { name: boolean; look: boolean };
}

/** Looks a name over before it is saved, and may show something first. */
export interface NameGuard {
  checking: boolean;
  /** True: go ahead. */
  check: (name: string) => Promise<boolean>;
  reset: () => void;
  notice: (name: string, saveAnyway: () => void) => ReactNode;
}

const inputClass =
  "h-9 w-full rounded-lg border border-border bg-background px-3 text-sm text-foreground outline-none transition-colors placeholder:text-muted-foreground/50 focus:border-primary/60 aria-invalid:border-red-400 pointer-coarse:text-[16px]";

const message = (error: unknown) =>
  error instanceof Error && error.message ? error.message : "Please try again.";

export function ProfilePanel({
  agent,
  isMain,
  taken,
  guard,
  onSave,
  onClearJob,
}: {
  /** Give the panel a key of the agent's id: another agent starts afresh. */
  agent: ProfileAgent;
  isMain: boolean;
  /** Whether another agent has this name already. */
  taken?: (name: string) => boolean;
  guard?: NameGuard;
  /** Both resolve once the agent shows the change, and throw what went wrong. */
  onSave: (change: ProfileChange) => Promise<void>;
  onClearJob: () => Promise<void>;
}) {
  const toast = useToast();
  const [name, setName] = useState(agent.name);
  const [label, setLabel] = useState(agent.label ?? "");
  const [draft, setDraft] = useState<AvatarDraft>(() => avatarDraftFrom(agent));
  const [saving, setSaving] = useState(false);

  // Changed elsewhere, in the agent's menu or another tab: what nobody is
  // editing here takes that over, so Save doesn't undo it.
  const [known, setKnown] = useState(agent);
  if (known !== agent) {
    setKnown(agent);
    if (name === known.name) setName(agent.name);
    if (label === (known.label ?? "")) setLabel(agent.label ?? "");
    const [before, now] = [avatarDraftFrom(known), avatarDraftFrom(agent)];
    // Only for a new look: an open Emoji or Image tab with nothing chosen yet
    // counts as the old one, and any other news about the agent keeps it open.
    if (!sameAvatar(before, now) && sameAvatar(draft, before)) setDraft(now);
  }

  // A picture that was just uploaded is the agent's own by now.
  const avatar = draft.file ? draft : { ...draft, avatarKey: agent.avatar_key ?? "" };
  const wanted = name.trim();
  const isTaken = Boolean(wanted && taken?.(wanted));
  const changed = {
    name: wanted !== agent.name,
    look:
      (!isMain && label.trim() !== (agent.label ?? "").trim()) ||
      (avatarChosen(avatar) && !sameAvatar(avatar, avatarDraftFrom(agent))),
  };
  const canSave = !saving && !guard?.checking && Boolean(wanted) && !isTaken && (changed.name || changed.look);

  async function save(checked = false) {
    if (!canSave) return;
    if (changed.name && guard && !checked && !(await guard.check(wanted))) return;
    guard?.reset();
    setSaving(true);
    try {
      await onSave({
        name: wanted,
        label: isMain ? "" : label.trim(),
        avatar: avatarChosen(avatar) ? avatar : avatarDraftFrom(agent),
        changed,
      });
      // Unless another picture was chosen meanwhile.
      setDraft((d) => (d.file && d.file === avatar.file ? { ...d, file: null } : d));
      toast({ title: `${wanted} updated` });
    } catch (error) {
      toast({ title: "Couldn't save", description: message(error) });
    } finally {
      setSaving(false);
    }
  }

  return (
    <SettingsSection title="Profile">
      <form
        className="@container"
        onSubmit={(event: FormEvent) => {
          event.preventDefault();
          void save();
        }}
      >
        <div className="space-y-5">
          <div className={cn("grid gap-4", !isMain && "@md:grid-cols-2")}>
            <label className="block space-y-1.5">
              <span className="text-[13px] text-muted-foreground">Name</span>
              <input
                value={name}
                onChange={(event) => setName(event.target.value)}
                maxLength={60}
                aria-invalid={isTaken || undefined}
                className={inputClass}
              />
            </label>
            {!isMain && (
              <label className="block space-y-1.5">
                <span className="text-[13px] text-muted-foreground">Badge</span>
                <input
                  value={label}
                  onChange={(event) => setLabel(event.target.value)}
                  maxLength={24}
                  placeholder="Profile"
                  className={inputClass}
                />
              </label>
            )}
            {isTaken && (
              <p role="alert" className="col-span-full text-[12.5px] text-red-400">
                You already have an agent called {wanted}.
              </p>
            )}
          </div>

          {guard?.notice(wanted, () => void save(true))}

          <AgentJob key={agent.job} name={agent.name} job={(agent.job ?? "").trim()} onClear={onClearJob} />

          <div className="space-y-1.5">
            <p className="text-[13px] text-muted-foreground">Avatar</p>
            <AvatarPicker draft={avatar} onChange={setDraft} name={wanted || agent.name} agentId={agent.id} />
          </div>

          <Button type="submit" disabled={!canSave}>
            {saving ? <Loader2 className="size-3.5 animate-spin" /> : null}
            Save
          </Button>
        </div>
      </form>
    </SettingsSection>
  );
}

// The agent's saved name, not the draft in the Name box: the sentences talk
// about the agent as it is now.
function AgentJob({ name, job, onClear }: { name: string; job: string; onClear: () => Promise<void> }) {
  const toast = useToast();
  const [confirming, setConfirming] = useState(false);
  const [clearing, setClearing] = useState(false);

  async function clear() {
    setClearing(true);
    try {
      await onClear();
      toast({ title: `${name}'s job cleared` });
      setConfirming(false);
    } catch (error) {
      toast({ title: "Couldn't clear", description: message(error) });
    } finally {
      setClearing(false);
    }
  }

  return (
    <div className="space-y-1.5">
      <p className="text-[13px] text-muted-foreground">{name}&apos;s job</p>
      {job ? (
        <>
          <p className="whitespace-pre-wrap break-words rounded-lg border border-border bg-muted/30 px-3 py-2 text-sm text-foreground">
            {job}
          </p>
          <p className="text-[12px] text-muted-foreground/80">
            {name} keeps this up to date from your chats. To change it, just tell {name}.
          </p>
          {confirming ? (
            <div className="space-y-2 rounded-lg border border-border px-3 py-2.5">
              <p className="text-[13px] font-medium text-foreground">Clear {name}&apos;s job?</p>
              <p className="text-[12.5px] text-muted-foreground">
                {name} will start with no job description. You can give it a new one any time by telling it.
              </p>
              <div className="flex items-center gap-2">
                <Button type="button" size="sm" variant="destructive" disabled={clearing} onClick={() => void clear()}>
                  {clearing ? <Loader2 className="size-3.5 animate-spin" /> : null}
                  Clear
                </Button>
                <Button type="button" size="sm" variant="ghost" disabled={clearing} onClick={() => setConfirming(false)}>
                  Cancel
                </Button>
              </div>
            </div>
          ) : (
            <Button type="button" size="sm" variant="outline" onClick={() => setConfirming(true)}>
              Clear
            </Button>
          )}
        </>
      ) : (
        <p className="text-[12.5px] text-muted-foreground">
          Tell {name} what you&apos;d like it to do, and it&apos;ll remember.
        </p>
      )}
    </div>
  );
}
