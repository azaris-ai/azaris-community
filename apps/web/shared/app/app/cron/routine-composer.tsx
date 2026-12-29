"use client";

import { useState } from "react";
import {
  AlertTriangle,
  ArrowUp,
  CalendarClock,
  FlaskConical,
  Loader2,
  MessageSquare,
  Send,
  Sparkles,
} from "lucide-react";

import { apiErrorMessage } from "@/lib/agent-files";
import type { DeliveryLegs } from "@/lib/queries/routines";
import { draftChannelLabel, type RoutineDraft, type RoutineDraftResult } from "@/lib/routine-draft";
import { createDraftedRoutine, draftRoutine } from "@/lib/routines-api";
import type { RoutineChannel } from "@/lib/types";
import { DeliveryPicker } from "./delivery-picker";

const FAILED = "Something went wrong. Try again.";

// RoutineComposer is the Routines page's plain-words box: the owner says
// what the agent should do and when, the agent drafts it (one turn of its
// own), and the page shows the draft to confirm.
// Nothing is created until "Create routine", which sends exactly what the
// preview shows. With no routines yet, one-tap starters sit under the box.
export function RoutineComposer({
  agentId,
  agentName,
  deliveryEnabled,
  channels,
  starters,
  onCreated,
  onAskInChat,
}: {
  agentId: string;
  agentName: string;
  /** The preview offers the Updates + channel picker. */
  deliveryEnabled: boolean;
  /** External channels connected now. */
  channels: RoutineChannel[];
  /** Shown under the box while it is idle; empty for none. */
  starters: string[];
  onCreated: () => void;
  /** Opens a chat with the agent, with `text` in the message box. */
  onAskInChat: (text?: string) => void;
}) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState<"drafting" | "creating" | null>(null);
  const [result, setResult] = useState<RoutineDraftResult | null>(null);
  // The words the current draft answers, for "Try again" and "Ask in chat".
  const [lastAsk, setLastAsk] = useState("");
  const [followUp, setFollowUp] = useState("");
  const [changing, setChanging] = useState(false);
  const [legs, setLegs] = useState<DeliveryLegs>({ azaris: true, external: "" });
  const [showPrompt, setShowPrompt] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const ask = async (words: string, draftId?: string) => {
    const trimmed = words.trim();
    if (!trimmed || busy) return;
    setBusy("drafting");
    setLastAsk(draftId ? lastAsk : trimmed);
    setCreateError(null);
    setNotice(null);
    setChanging(false);
    setFollowUp("");
    const res = await draftRoutine(agentId, trimmed, draftId).catch(
      (err: unknown): RoutineDraftResult => ({ error: apiErrorMessage(err, FAILED), draft_id: draftId }),
    );
    setResult(res);
    setShowPrompt(false);
    if (res.draft) {
      const channel = res.draft.channel;
      setLegs({ azaris: true, external: channels.some((c) => c.id === channel) ? channel : "" });
    }
    if (res.created) onCreated();
    setBusy(null);
  };

  const reset = () => {
    setResult(null);
    setChanging(false);
    setFollowUp("");
    setCreateError(null);
  };

  const create = async (draft: RoutineDraft) => {
    setBusy("creating");
    setCreateError(null);
    try {
      const res = await createDraftedRoutine(agentId, draft, deliveryEnabled ? legs : undefined);
      setNotice(
        res.first_run
          ? `Created “${draft.name}”. Its first run is checking it works now.`
          : `Created “${draft.name}”.`,
      );
      setText("");
      reset();
      onCreated();
    } catch (err) {
      setCreateError(apiErrorMessage(err, FAILED));
    } finally {
      setBusy(null);
    }
  };

  const drafting = busy === "drafting";
  const draft = result?.draft;

  return (
    <section className="mb-6 space-y-3">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void ask(text);
        }}
        className="rounded-xl border border-border bg-card/40 p-3 focus-within:ring-1 focus-within:ring-ring"
      >
        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void ask(text);
            }
          }}
          placeholder={`What should ${agentName} do, and when?`}
          aria-label="Describe a routine"
          rows={2}
          maxLength={2000}
          disabled={busy !== null}
          className="w-full resize-none bg-transparent text-[16px] leading-relaxed sm:text-[14px] text-foreground placeholder:text-muted-foreground/60 focus:outline-none disabled:opacity-60"
        />
        <div className="flex items-center justify-between gap-3">
          <p className="text-[11px] text-muted-foreground/70">
            {agentName} drafts it and you confirm before anything runs.
          </p>
          <button
            type="submit"
            disabled={busy !== null || !text.trim()}
            aria-label="Draft routine"
            className="inline-flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-40"
          >
            {drafting ? <Loader2 className="size-4 animate-spin" /> : <ArrowUp className="size-4" />}
          </button>
        </div>
      </form>

      {drafting && (
        <p className="flex items-center gap-2 px-1 text-[13px] text-muted-foreground" role="status">
          <Loader2 className="size-3.5 animate-spin" />
          {agentName} is drafting your routine…
        </p>
      )}

      {notice && !result && !drafting && (
        <p className="px-1 text-[13px] text-emerald-300/90" role="status">
          {notice}
        </p>
      )}

      {!drafting && draft && (
        <div className="space-y-3 rounded-xl border border-primary/30 bg-primary/[0.04] p-4">
          <p className="flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wide text-primary/90">
            <Sparkles className="size-3" />
            Draft · nothing runs until you create it
          </p>
          <p className="text-[15px] font-medium text-foreground">{draft.name}</p>
          <dl className="space-y-2 text-[13px]">
            <Row label="When">
              <span className="inline-flex items-center gap-1.5">
                <CalendarClock className="size-3.5 shrink-0 text-muted-foreground" />
                {draft.when}
              </span>
            </Row>
            <Row label="What it will do">
              <span>{draft.summary}</span>
              <button
                type="button"
                aria-expanded={showPrompt}
                onClick={() => setShowPrompt((v) => !v)}
                className="mt-1 block text-[12px] text-primary hover:underline"
              >
                {showPrompt ? "Hide instructions" : "Show instructions"}
              </button>
              {showPrompt && (
                <pre className="mt-2 max-h-60 overflow-y-auto whitespace-pre-wrap rounded-lg border border-border/70 bg-background/60 p-2.5 font-sans text-[12px] leading-relaxed text-muted-foreground">
                  {draft.prompt}
                </pre>
              )}
            </Row>
            <Row label="Results go to">
              {deliveryEnabled ? (
                <DeliveryPicker legs={legs} onChange={setLegs} channels={channels} />
              ) : (
                <span>{draftChannelLabel(draft.channel)}</span>
              )}
            </Row>
          </dl>
          {draft.check && (
            <p className="flex items-start gap-1.5 text-[12px] text-muted-foreground">
              <FlaskConical className="mt-0.5 size-3.5 shrink-0" />
              The first run checks it works.
            </p>
          )}
          {draft.needs && (
            <p className="flex items-start gap-1.5 rounded-lg border border-amber-500/20 bg-amber-500/[0.04] px-2.5 py-1.5 text-[12px] text-amber-200/90">
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
              <span className="min-w-0">{draft.needs}</span>
            </p>
          )}
          {createError && <ErrorBox>{createError}</ErrorBox>}
          {changing ? (
            <FollowUp
              value={followUp}
              onChange={setFollowUp}
              placeholder="What should change?"
              onSend={() => void ask(followUp, result?.draft_id)}
              onCancel={() => setChanging(false)}
            />
          ) : (
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <button
                type="button"
                onClick={() => void create(draft)}
                disabled={busy !== null}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-primary px-3 text-[12px] font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-50"
              >
                {busy === "creating" && <Loader2 className="size-3.5 animate-spin" />}
                Create routine
              </button>
              <SecondaryButton onClick={() => setChanging(true)} disabled={busy !== null}>
                Change it
              </SecondaryButton>
              <SecondaryButton onClick={reset} disabled={busy !== null}>
                Cancel
              </SecondaryButton>
            </div>
          )}
        </div>
      )}

      {!drafting && result?.question && (
        <div className="space-y-3 rounded-xl border border-border bg-card/40 p-4">
          <p className="flex items-start gap-2 text-[14px] text-foreground">
            <MessageSquare className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
            <span>
              <span className="text-muted-foreground">{agentName} asks: </span>
              {result.question}
            </span>
          </p>
          <FollowUp
            value={followUp}
            onChange={setFollowUp}
            placeholder="Your answer"
            onSend={() => void ask(followUp, result.draft_id)}
            onCancel={reset}
          />
        </div>
      )}

      {!drafting && result?.created && (
        <div className="flex items-center justify-between gap-3 rounded-xl border border-border bg-card/40 px-4 py-3 text-[13px] text-foreground">
          <span>
            {agentName} already set up “{result.created.name || "the routine"}”. It&apos;s in the list below.
          </span>
          <SecondaryButton onClick={reset}>OK</SecondaryButton>
        </div>
      )}

      {!drafting && result?.error && (
        <div className="space-y-2">
          <ErrorBox>{result.error}</ErrorBox>
          {result.reply && (
            <details className="rounded-lg border border-border/70 bg-card/30 px-3 py-2 text-[12px] text-muted-foreground">
              <summary className="cursor-pointer">What {agentName} said</summary>
              <p className="mt-2 whitespace-pre-wrap">{result.reply}</p>
            </details>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <SecondaryButton onClick={() => void ask(lastAsk, result.draft_id)} disabled={!lastAsk}>
              Try again
            </SecondaryButton>
            <SecondaryButton onClick={() => onAskInChat(lastAsk)} disabled={!lastAsk}>
              Ask in chat
            </SecondaryButton>
            <SecondaryButton onClick={reset}>Dismiss</SecondaryButton>
          </div>
        </div>
      )}

      {starters.length > 0 && !result && !drafting && (
        <div className="space-y-2.5 pt-2">
          <p className="px-1 text-[13px] text-muted-foreground">Or start from one of these:</p>
          <div className="flex flex-wrap gap-2">
            {starters.map((s) => (
              <button
                key={s}
                type="button"
                onClick={() => {
                  setText(s);
                  void ask(s);
                }}
                disabled={busy !== null}
                className="rounded-full border border-border bg-input/20 px-3 py-1.5 text-left text-[12px] text-foreground transition-colors hover:bg-muted/40 disabled:opacity-50"
              >
                {s}
              </button>
            ))}
          </div>
          <p className="px-1 text-[12px] text-muted-foreground/80">
            You can also{" "}
            <button
              type="button"
              onClick={() => onAskInChat()}
              className="text-primary hover:underline"
            >
              ask {agentName} in chat
            </button>
            .
          </p>
        </div>
      )}
    </section>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid gap-0.5 @lg/page:grid-cols-[8.5rem_1fr] @lg/page:gap-3">
      <dt className="text-muted-foreground/70">{label}</dt>
      <dd className="min-w-0 text-foreground/90">{children}</dd>
    </div>
  );
}

function FollowUp({
  value,
  onChange,
  placeholder,
  onSend,
  onCancel,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder: string;
  onSend: () => void;
  onCancel: () => void;
}) {
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (value.trim()) onSend();
      }}
      className="flex items-center gap-2"
    >
      <input
        autoFocus
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        aria-label={placeholder}
        maxLength={2000}
        className="min-w-0 flex-1 rounded-lg border border-border bg-input/30 px-2.5 py-1.5 text-[16px] text-foreground sm:text-[13px] placeholder:text-muted-foreground/50 focus:outline-none focus:ring-1 focus:ring-ring"
      />
      <button
        type="submit"
        disabled={!value.trim()}
        className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-primary px-3 text-[12px] font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-40"
      >
        <Send className="size-3.5" />
        Send
      </button>
      <SecondaryButton onClick={onCancel}>Cancel</SecondaryButton>
    </form>
  );
}

function SecondaryButton({
  children,
  onClick,
  disabled = false,
}: {
  children: React.ReactNode;
  onClick: () => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className="inline-flex h-8 items-center rounded-lg border border-border px-3 text-[12px] font-medium text-muted-foreground transition-colors hover:bg-muted/40 hover:text-foreground disabled:opacity-50"
    >
      {children}
    </button>
  );
}

function ErrorBox({ children }: { children: React.ReactNode }) {
  return (
    <div role="alert" className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-[13px] text-red-300">
      {children}
    </div>
  );
}
