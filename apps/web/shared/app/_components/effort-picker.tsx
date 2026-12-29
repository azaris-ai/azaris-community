"use client";

import { useEffect, useId, useRef, useState, useSyncExternalStore } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";

import { EffortIcon } from "@/app/_components/effort-icon";
import { Button } from "@/app/_components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogTitle } from "@/app/_components/ui/dialog";
import { Menu } from "@/app/_components/ui/menu";
import { useOptionalAppContext } from "@/app/_hooks/app-context";
import { useToast } from "@/app/_components/toast";
import { ApiError } from "@/lib/api";
import { effectiveChatModel, pendingChatModel, runningModelRow, subscribePendingChatModel } from "@/lib/chat-model";
import {
  agentEffort,
  offeredEfforts,
  effectiveChatEffort,
  effortLabel,
  pendingChatEffort,
  persistentCost,
  persistentHours,
  saveChatEffort,
  sentChatEffort,
  setPendingChatEffort,
  subscribePendingChatEffort,
} from "@/lib/chat-effort";
import { providerModelsOptions } from "@/lib/model-picker";
import { queryKeys } from "@/lib/query-keys";
import { sessionsOptions } from "@/lib/queries/sessions";
import type { ChatSessionSummary } from "@/lib/types";
import { cn } from "@/lib/utils";

/**
 * The composer's Effort pill, beside the model picker: how hard the model
 * thinks in this conversation. A pick applies to this chat only, from the
 * next message, with no restart (lib/chat-effort.ts); the agent's own effort
 * (Settings → AI model → Effort) is what a chat without one uses.
 *
 * Persistent, where the chat's model has it, can spend hours and a good part
 * of a ChatGPT plan on one message, so picking it says so and asks first.
 */
export function EffortPicker({ agentId, sessionKey, disabled }: { agentId: string; sessionKey: string; disabled?: boolean }) {
  const models = useQuery({ ...providerModelsOptions(agentId), enabled: !!agentId });
  const sessions = useQuery({ ...sessionsOptions(agentId), enabled: !!agentId });
  const waiting = useSyncExternalStore(
    subscribePendingChatEffort,
    () => pendingChatEffort(agentId, sessionKey),
    () => undefined,
  );
  const waitingModel = useSyncExternalStore(
    subscribePendingChatModel,
    () => pendingChatModel(agentId, sessionKey),
    () => undefined,
  );
  const qc = useQueryClient();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [asking, setAsking] = useState(false);
  const [saving, setSaving] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  // A free trial and the Starter plan think at Medium or below on Azaris AI,
  // as they stay on the Standard model: the levels above show "Pro".
  const plan = useOptionalAppContext()?.me?.plan;
  const listed = sessions.data?.find((s) => s.session_key === sessionKey);
  const persistentAvailable = !!models.data?.configured && !!runningModelRow(models.data, listed, waitingModel)?.persistent;
  // Persistent held for a new chat's first message, and then a model without
  // it: the server would refuse the message, so the pick goes.
  const pickLost = waiting === "persistent" && !!models.data && !persistentAvailable;
  useEffect(() => {
    if (pickLost) setPendingChatEffort(agentId, sessionKey, undefined);
  }, [pickLost, agentId, sessionKey]);

  // Nothing to think with until a model is connected.
  if (!models.data?.configured) return null;
  const picked = effectiveChatEffort(listed, waiting);
  const chatEffort = sentChatEffort(picked, persistentAvailable);
  const agents = agentEffort(models.data.reasoning_effort);
  const current = chatEffort === "persistent" ? "persistent" : agentEffort(chatEffort || agents);
  const lockedPlan = models.data.provider === "managed" && !!plan?.locked?.includes("models");
  const locked = (e: string) => lockedPlan && (e === "high" || e === "xhigh" || e === "max");
  // Max is on the menu when the model this chat runs on has it.
  const modelId = effectiveChatModel(models.data, listed, waitingModel) || models.data.model;
  const maxAvailable = !!models.data.models.find((m) => m.id === modelId)?.max_effort;
  const lockReason =
    plan?.status === "trial"
      ? "Your free trial thinks at Medium or below. Start your plan in Settings → Billing for more."
      : "The Starter plan thinks at Medium or below. Upgrade to Pro in Settings → Billing for more.";

  const limits = models.data.persistent_limits;
  const cost = persistentCost(limits);
  const closeAsking = () => {
    setAsking(false);
    triggerRef.current?.focus({ preventScroll: true });
  };

  function choose(next: string) {
    setOpen(false);
    if (next === "persistent" && chatEffort !== "persistent") setAsking(true);
    else void pick(next);
  }

  async function pick(next: string) {
    if (next === picked) return;
    const done = () =>
      toast(
        next
          ? {
              title: next === "persistent" ? "This chat uses Persistent" : `This chat thinks at ${effortLabel(next)}`,
              description: `From the next message. Your agent stays at ${effortLabel(agents)} everywhere else.`,
              duration: 6000,
            }
          : { title: "This chat uses the agent's effort again", description: `${effortLabel(agents)}, from the next message.`, duration: 4000 },
      );
    if (!listed) {
      setPendingChatEffort(agentId, sessionKey, next);
      done();
      return;
    }
    setSaving(true);
    try {
      const saved = await saveChatEffort(agentId, sessionKey, next);
      setPendingChatEffort(agentId, sessionKey, undefined);
      qc.setQueryData<ChatSessionSummary[]>(queryKeys.sessions(agentId), (prev) =>
        prev?.map((row) => (row.session_key === sessionKey ? { ...row, chat_effort: saved?.chat_effort || undefined } : row)),
      );
      done();
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) {
        // Listed, but gone from the server: the first message carries it.
        setPendingChatEffort(agentId, sessionKey, next);
        done();
        return;
      }
      // Refused: the model or the plan changed since this list was read.
      if (next === "persistent") void qc.invalidateQueries({ queryKey: queryKeys.providerModels(agentId) });
      toast({ title: "Couldn't change this chat's effort", description: err instanceof Error ? err.message : String(err) });
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        // Not disabled while it saves: that would drop the keyboard focus the
        // confirm just gave back.
        aria-disabled={saving || undefined}
        onClick={() => (saving ? undefined : setOpen((o) => !o))}
        title={chatEffort ? `This chat's effort. Your agent's is ${effortLabel(agents)}.` : "How hard the model thinks in this chat"}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Effort: ${effortLabel(current)}`}
        data-chat-effort={chatEffort || undefined}
        className="ml-1.5 flex h-8 shrink-0 items-center gap-1.5 rounded-full border border-border px-3 text-[13px] text-foreground transition-colors hover:bg-muted-foreground/10 disabled:opacity-50 aria-disabled:opacity-50"
      >
        {saving ? <Loader2 className="size-4 animate-spin" /> : <EffortIcon effort={current} className="size-4" />}
        <span>{effortLabel(current)}</span>
      </button>
      <Menu open={open} onOpenChange={setOpen} anchorRef={triggerRef} side="top" role="menu" aria-label="Effort for this chat" className="w-48 p-1">
        {offeredEfforts(maxAvailable, current, persistentAvailable).map((e) => {
          const selected = current === e.value;
          const lock = locked(e.value);
          const persistent = e.value === "persistent";
          return (
            <button
              key={e.value}
              type="button"
              role="menuitemradio"
              aria-checked={selected}
              aria-disabled={lock || undefined}
              title={lock ? lockReason : persistent ? cost : e.hint}
              onClick={() => (lock ? undefined : choose(e.value === agents ? "" : e.value))}
              className={cn(
                "flex w-full items-center gap-3 rounded-lg px-2.5 py-2 text-left text-[14px] transition-colors",
                selected ? "text-foreground" : "text-muted-foreground",
                lock ? "cursor-default opacity-70" : "hover:bg-muted/50 hover:text-foreground",
              )}
            >
              <EffortIcon effort={e.value} className="size-[18px]" />
              <span className="min-w-0 flex-1 truncate">
                {e.label}
                {persistent && <span className="block truncate text-[12px] text-muted-foreground/80">{persistentHours(limits)}</span>}
              </span>
              {lock ? (
                <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground">Pro</span>
              ) : null}
            </button>
          );
        })}
      </Menu>
      <Dialog open={asking} onOpenChange={(next) => (next ? setAsking(true) : closeAsking())}>
        <ConfirmPersistent
          cost={cost}
          onCancel={closeAsking}
          onConfirm={() => {
            closeAsking();
            void pick("persistent");
          }}
        />
      </Dialog>
    </>
  );
}

/** Asked at every pick of Persistent: what it can take, before it can. */
function ConfirmPersistent({ cost, onCancel, onConfirm }: { cost: string; onCancel: () => void; onConfirm: () => void }) {
  const id = useId();
  return (
    <DialogContent className="max-w-sm" aria-labelledby={`${id}-title`} aria-describedby={`${id}-cost`}>
      <DialogTitle id={`${id}-title`}>Use Persistent in this chat?</DialogTitle>
      <div id={`${id}-cost`} className="mt-3 flex flex-col gap-2 text-[13px] leading-5 text-muted-foreground">
        <p>{cost}</p>
        <p>Every message you send in this chat uses it until you pick another effort.</p>
      </div>
      <ConfirmButtons onCancel={onCancel} onConfirm={onConfirm} />
    </DialogContent>
  );
}

function ConfirmButtons({ onCancel, onConfirm }: { onCancel: () => void; onConfirm: () => void }) {
  const cancel = useRef<HTMLButtonElement>(null);
  const confirm = useRef<HTMLButtonElement>(null);
  // The menu this came from is gone, and the keyboard's place with it. On
  // Cancel, so a second Enter doesn't say yes, and Tab stays between the two.
  useEffect(() => cancel.current?.focus({ preventScroll: true }), []);
  return (
    <DialogFooter
      className="mt-5"
      onKeyDown={(e) => {
        if (e.key !== "Tab") return;
        e.preventDefault();
        (document.activeElement === cancel.current ? confirm : cancel).current?.focus();
      }}
    >
      <Button ref={cancel} variant="ghost" onClick={onCancel}>
        Cancel
      </Button>
      <Button ref={confirm} onClick={onConfirm}>
        Use Persistent
      </Button>
    </DialogFooter>
  );
}
