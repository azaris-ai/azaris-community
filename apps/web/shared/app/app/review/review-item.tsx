"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ArrowLeft, ArrowUp, Check, ChevronDown, ExternalLink, Loader2, RotateCcw, Send, Undo2, X } from "lucide-react";

import { Menu, MenuItem } from "@/app/_components/ui/menu";
import { formatWhen } from "@/app/app/files/shared";
import {
  agentPosts,
  isOpenItem,
  markedDone,
  marksDoneOnly,
  reviewStatusLabel,
  sendTarget,
  type ReviewButton,
  type ReviewItem,
  type ReviewRecipient,
  type ReviewRecipientCheck,
  type ReviewWorkflow,
} from "@/lib/review";
import { sourceLinkLabel } from "@/lib/review-source-link";
import { cn } from "@/lib/utils";
import { itemTone } from "./review-list";
import { REVIEW_DRAFT_ID, REVIEW_REVISE_ID } from "./use-review-hotkeys";

// One item, top to bottom: what they said, what the agent checked, the
// reply (a text box, always) and its one-tap changes; pinned under it the
// revise line and the controls. Send sends what is in the box.

const SKIP_REASONS = ["Not needed", "Wrong info", "I'll handle it", "Spam"];
const DEFAULT_BUTTONS: ReviewButton[] = [
  { id: "send", label: "Send", kind: "send" },
  { id: "revise", label: "Revise", kind: "revise" },
  { id: "skip", label: "Don't send", kind: "skip" },
];

/** Who the send goes to, as the page loaded it (null: no recipients). */
export interface RecipientsState {
  check: ReviewRecipientCheck | null | undefined;
  loading: boolean;
  failed: boolean;
  /** The server's own words for a failure a retry won't fix (addresses
   * that aren't valid); otherwise the generic line. */
  failedMessage?: string;
}

export function ReviewItemPane({
  item,
  workflow,
  recipients,
  busy,
  error,
  onSend,
  onSkip,
  onRevise,
  onUndo,
  onBack,
  onOpenChat,
  agentName,
}: {
  item: ReviewItem;
  workflow: ReviewWorkflow | null;
  recipients: RecipientsState;
  busy: boolean;
  error: string | null;
  onSend: (draft: string) => void;
  onSkip: (reason: string) => void;
  onRevise: (instruction: string) => void;
  onUndo: () => void;
  onBack: () => void;
  /** Opens the chat the item came from, where an app keeps it. */
  onOpenChat?: (sessionKey: string) => void;
  /** The owner's agent's name for an id, so a hand-off names who gets it. */
  agentName?: (id: string) => string | undefined;
}) {
  // The box holds the owner's edits until Send; a new version from the
  // agent (or a different item) replaces them.
  const [draft, setDraft] = useState(item.draft);
  const [instruction, setInstruction] = useState("");
  const [showAll, setShowAll] = useState(false);
  const [skipOpen, setSkipOpen] = useState(false);
  const skipRef = useRef<HTMLButtonElement>(null);
  const draftRef = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    setDraft(item.draft);
    setInstruction("");
    setShowAll(false);
  }, [item.id, item.draft_version, item.draft]);
  // Grow the box with its content, never scroll inside it.
  useEffect(() => {
    const el = draftRef.current;
    if (!el) return;
    el.style.height = "0px";
    el.style.height = Math.max(120, el.scrollHeight + 2) + "px";
  }, [draft, item.id]);

  const open = isOpenItem(item);
  // A failed send is decided again like a pending one: Send retries it.
  const decidable = item.status === "pending" || item.status === "stale" || item.status === "failed";
  const edited = draft.trimEnd() !== item.draft;
  // A none item's Send sends nothing, so it never says Send.
  const doneOnly = marksDoneOnly(item);
  const buttons = workflow?.buttons?.length ? workflow.buttons : DEFAULT_BUTTONS;
  const presets = workflow?.revise_presets?.length ? workflow.revise_presets : ["Shorter", "Warmer", "More formal"];
  const lines = item.original_text.split("\n");
  const long = lines.length > 12 || item.original_text.length > 1200;
  const shown = showAll || !long ? item.original_text : lines.slice(0, 10).join("\n").slice(0, 1200);

  function revise(text: string) {
    const t = text.trim();
    if (!t || busy || !decidable) return;
    onRevise(t);
  }

  return (
    // Keyed by item id in the page, so each new item slides in: after a
    // decision the next one visibly arrives.
    <div className="review-item-in flex h-full min-h-0 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-3xl px-4 pb-6 pt-4 @xl:px-8">
          <button type="button" onClick={onBack} className="mb-3 flex items-center gap-1 text-[12px] text-muted-foreground @3xl/page:hidden">
            <ArrowLeft className="size-3.5" /> Back to the queue
          </button>

          <header className="mb-4">
            <div className="flex items-start justify-between gap-3">
              <h2 className="min-w-0 text-[17px] font-semibold leading-snug tracking-tight text-foreground">
                {item.title || item.sender_name || "Review"}
              </h2>
              <span className="flex shrink-0 items-center gap-1.5">
                {item.score !== undefined && (
                  <span className="rounded-md bg-muted/40 px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground ring-1 ring-inset ring-border">
                    Score {item.score}
                  </span>
                )}
                {!decidable && (
                  <span className={cn("rounded-md px-1.5 py-0.5 text-[10px] font-medium ring-1 ring-inset", itemTone(item))}>
                    {reviewStatusLabel(item)}
                  </span>
                )}
              </span>
            </div>
            <p className="mt-1 flex flex-wrap items-center gap-x-2 text-[12px] text-muted-foreground">
              {(item.sender_name || item.sender_ref) && <span>{item.sender_name || item.sender_ref}</span>}
              {item.sender_name && item.sender_ref && <span className="text-muted-foreground/50">{item.sender_ref}</span>}
              {item.workflow_name && <span>{(item.sender_name || item.sender_ref) && "· "}{item.workflow_name}</span>}
              <span>{(item.sender_name || item.sender_ref || item.workflow_name) && "· "}{formatWhen(item.created_at)}</span>
              {item.session_key && onOpenChat && (
                <button type="button" onClick={() => onOpenChat(item.session_key!)} className="text-primary hover:underline">
                  Open chat
                </button>
              )}
              {item.source_url && (
                <a href={item.source_url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-primary hover:underline">
                  {sourceLinkLabel(item.source_url)} <ExternalLink className="size-3" />
                </a>
              )}
            </p>
            {item.summary && <p className="mt-2 text-[13px] leading-relaxed text-foreground/90">{item.summary}</p>}
          </header>

          <StatusBanner item={item} busy={busy} onUndo={onUndo} onResend={draft.trim() ? () => onSend(draft) : undefined} />
          {error && (
            <div role="alert" className="mb-4 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-[13px] text-red-300">{error}</div>
          )}

          {item.original_text && <Section label="They said">
            <p className="whitespace-pre-wrap text-[13px] leading-relaxed text-foreground/90">{shown}</p>
            {long && (
              <button type="button" onClick={() => setShowAll((v) => !v)} className="mt-1.5 text-[12px] text-primary hover:underline">
                {showAll ? "Show less" : "Show the whole message"}
              </button>
            )}
          </Section>}

          {item.context.length > 0 && (
            <Section label="Checked">
              <ul className="space-y-1">
                {item.context.map((c, i) => (
                  <li key={i} className="flex gap-2 text-[13px] leading-relaxed">
                    <span className="shrink-0 font-medium text-foreground">{c.label}</span>
                    <span className="min-w-0 text-foreground/80">
                      {c.text}
                      {c.url && (
                        <a href={c.url} target="_blank" rel="noreferrer" className="ml-1 inline-flex items-center align-middle text-primary">
                          <ExternalLink className="size-3" />
                        </a>
                      )}
                    </span>
                  </li>
                ))}
              </ul>
            </Section>
          )}

          <Section
            label={item.original_text ? "Reply" : "Draft"}
            aside={
              <span className="text-[11px] text-muted-foreground">
                {item.draft_edited === undefined
                  ? `v${item.draft_version}${edited ? " · edited" : ""}`
                  : (item.draft_edited || edited) && "edited"}
              </span>
            }
          >
            <textarea
              id={REVIEW_DRAFT_ID}
              ref={draftRef}
              aria-label="Draft"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              readOnly={!decidable || busy}
              spellCheck
              className={cn(
                "w-full resize-none rounded-lg border border-border bg-input/30 px-3 py-2.5 text-[13px] leading-relaxed text-foreground outline-none transition-colors focus:border-primary/50",
                (!decidable || busy) && "opacity-80",
              )}
            />
            {/* The one-tap changes: on a phone three equal columns, each a
                44px target, a long owner preset wrapping to a second line;
                where there is room the pills. */}
            {decidable && (
              <div className="mt-2 grid grid-cols-3 gap-2 @md:flex @md:flex-wrap @md:items-center @md:gap-1.5">
                {presets.map((p) => (
                  <button
                    key={p}
                    type="button"
                    disabled={busy}
                    onClick={() => revise(p)}
                    className="min-h-11 rounded-lg border border-border bg-input/30 px-2 py-1.5 text-[13px] font-medium leading-tight text-foreground transition-colors hover:bg-muted/40 disabled:opacity-50 @md:min-h-0 @md:rounded-full @md:px-2.5 @md:py-1 @md:text-[12px] @md:font-normal @md:leading-normal"
                  >
                    {p}
                  </button>
                ))}
              </div>
            )}
          </Section>

          {item.decision && !open && (
            <p className="text-[12px] text-muted-foreground">
              {item.decision.action === "skip"
                ? "Not sent"
                : item.decision.action === "send"
                  ? markedDone(item)
                    ? "Marked done"
                    : "Sent"
                  : "Revised"}
              {item.decision.via && item.decision.via !== "azaris" && ` · from ${channelName(item.decision.via)}`}
              {item.decision.reason && ` · ${item.decision.reason}`}
              {item.decided_at && ` · ${formatWhen(item.decided_at)}`}
            </p>
          )}
        </div>
      </div>

      {/* The controls, in the reply's own column (the same max-width and
          padding as the body above, so Send starts under the box; padding
          on the outer wrapper used to leave it 32px to the left). The row
          is the iPhone app's: every
          control the same size, 52px tall, so none reads as secondary by
          accident and a thumb can't miss. The shortcuts are one legend under the row rather
          than a key chip in every button. The change line leads the bar, as
          on iOS: in the scroll it sat under the fold on a
          phone, away from the Revise that focuses it. */}
      {decidable && (
        <div className="shrink-0 border-t border-border bg-card/50 py-3 pb-[max(env(safe-area-inset-bottom),0.75rem)]">
          <div className="mx-auto flex max-w-3xl flex-col gap-2 px-4 @xl:px-8">
          <div className="flex min-h-12 items-center gap-2 rounded-xl border border-border bg-input/30 pl-3.5 pr-1.5 transition-colors focus-within:border-primary/50">
            <input
              id={REVIEW_REVISE_ID}
              value={instruction}
              onChange={(e) => setInstruction(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  revise(instruction);
                }
              }}
              enterKeyHint="send"
              disabled={busy}
              placeholder="Ask for a change…"
              aria-label="Ask for a change"
              // 16px on a phone: Safari zooms into anything smaller.
              className="min-w-0 flex-1 bg-transparent py-2 text-[16px] text-foreground outline-none placeholder:text-muted-foreground disabled:opacity-50 @md:text-[13px]"
            />
            <button
              type="button"
              disabled={busy || !instruction.trim()}
              onClick={() => revise(instruction)}
              aria-label="Ask for this change"
              className="flex size-9 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground transition-all hover:bg-primary/90 disabled:opacity-25"
            >
              <ArrowUp className="size-4" strokeWidth={2.5} />
            </button>
          </div>
          {doneOnly ? (
            <p className="text-[12px] text-muted-foreground">
              Mark done only closes this in Azaris. Nothing is sent: this workflow has no send action.
            </p>
          ) : (
            <>
              <AgentSendLine item={item} agentName={agentName} />
              <RecipientsLine state={recipients} />
            </>
          )}
          <div className="grid grid-cols-3 gap-2">
            {buttons.map((b) => {
              switch (b.kind) {
                case "send":
                  return (
                    <button
                      key={b.id}
                      type="button"
                      disabled={busy || !draft.trim()}
                      onClick={() => onSend(draft)}
                      className="inline-flex min-h-13 items-center justify-center gap-1 whitespace-nowrap rounded-xl bg-primary px-1 text-[14px] font-semibold @xl:gap-1.5 @xl:px-2 @xl:text-[15px] text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-60"
                    >
                      {busy ? <Loader2 className="size-4 animate-spin" /> : doneOnly ? <Check className="size-4" /> : <Send className="size-4" />}
                      {doneOnly ? "Mark done" : item.status === "failed" ? "Resend" : b.label}
                    </button>
                  );
                case "revise":
                  return (
                    <button
                      key={b.id}
                      type="button"
                      disabled={busy}
                      onClick={() => document.getElementById(REVIEW_REVISE_ID)?.focus()}
                      className="inline-flex min-h-13 items-center justify-center gap-1 whitespace-nowrap rounded-xl border border-border bg-input/30 px-1 text-[14px] font-semibold @xl:gap-1.5 @xl:px-2 @xl:text-[15px] text-foreground transition-colors hover:bg-muted/40 disabled:opacity-50"
                    >
                      <RotateCcw className="size-4" />
                      {b.label}
                    </button>
                  );
                case "skip":
                  // A split button: Don't send itself decides at once, with no
                  // reason, as D does; the chevron beside it offers the
                  // reasons. The menu sits in the body: it measures from the
                  // window, which a container it stands in could stop.
                  return (
                    <span key={b.id} className="flex min-w-0">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => onSkip("")}
                        className="inline-flex min-h-13 min-w-0 flex-1 items-center justify-center gap-1 whitespace-nowrap rounded-l-xl border border-border bg-input/30 px-1 text-[14px] font-semibold @xl:gap-1.5 @xl:px-2 @xl:text-[15px] text-foreground transition-colors hover:bg-muted/40 disabled:opacity-50"
                      >
                        <X className="hidden size-4 @md:block" />
                        {b.label}
                      </button>
                      <button
                        ref={skipRef}
                        type="button"
                        disabled={busy}
                        onClick={() => setSkipOpen((v) => !v)}
                        aria-haspopup="menu"
                        aria-expanded={skipOpen}
                        aria-label={`${b.label}, with a reason`}
                        title="With a reason"
                        className="inline-flex min-h-13 w-8 shrink-0 items-center justify-center rounded-r-xl border border-l-0 border-border bg-input/30 text-muted-foreground transition-colors hover:bg-muted/40 hover:text-foreground disabled:opacity-50 @xl:w-9"
                      >
                        <ChevronDown className="size-4" />
                      </button>
                      {skipOpen && createPortal(<Menu open onOpenChange={setSkipOpen} anchorRef={skipRef} side="top" align="end" className="w-44">
                        {SKIP_REASONS.map((r) => (
                          <MenuItem
                            key={r}
                            onSelect={() => {
                              setSkipOpen(false);
                              onSkip(r);
                            }}
                          >
                            {r}
                          </MenuItem>
                        ))}
                        <MenuItem
                          onSelect={() => {
                            setSkipOpen(false);
                            onSkip("");
                          }}
                        >
                          No reason
                        </MenuItem>
                      </Menu>, document.body)}
                    </span>
                  );
                default:
                  return null;
              }
            })}
          </div>
            <span className="hidden items-center justify-end gap-3 text-[11px] text-muted-foreground @md:flex">
              <Shortcut keys={["↵"]}>{doneOnly ? "mark done" : "send"}</Shortcut>
              <Shortcut keys={["R"]}>revise</Shortcut>
              <Shortcut keys={["D"]}>don&apos;t send</Shortcut>
              <Shortcut keys={["J", "K"]}>next</Shortcut>
              <Shortcut keys={["E"]}>edit</Shortcut>
            </span>
          </div>
        </div>
      )}
    </div>
  );
}

/** One entry of the shortcut legend: the key, then what it does. */
function Shortcut({ keys, children }: { keys: string[]; children: React.ReactNode }) {
  return (
    <span className="inline-flex items-center gap-1">
      {keys.map((k) => (
        <kbd key={k} className="rounded border border-border bg-muted/40 px-1.5 py-px font-sans text-[10px] font-medium text-foreground/80">
          {k}
        </kbd>
      ))}
      {children}
    </span>
  );
}

function Section({ label, aside, children }: { label: string; aside?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="mb-5">
      <div className="mb-1.5 flex items-center justify-between">
        <h3 className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{label}</h3>
        {aside}
      </div>
      {children}
    </section>
  );
}

/** Where an agent_send goes and with what, as the agent staged it: the
 * owner approves these along with the text. */
function AgentSendLine({ item, agentName }: { item: ReviewItem; agentName?: (id: string) => string | undefined }) {
  // The recipients line under this one says it when the item carries them.
  if (item.action?.kind !== "agent_send" || item.recipients) return null;
  const to = typeof item.action.to === "string" ? item.action.to : "";
  const tool = typeof item.action.tool === "string" ? item.action.tool : "";
  if (!to && !tool) return null;
  const target = sendTarget(item, agentName);
  if (target.handoff) {
    // A task for another agent, by its name: the raw id says nothing.
    return (
      <p className="text-[12px] text-muted-foreground">
        Your agent hands this to <span className="text-foreground">{target.label}</span> as a task.
      </p>
    );
  }
  return (
    <p className="text-[12px] text-muted-foreground">
      Your agent sends this{to && <> to <span className="text-foreground">{to}</span></>}
      {tool && <> with <span className="font-mono text-[11px] text-foreground/80">{tool}</span></>}.
    </p>
  );
}

const RECIPIENT_FIELDS: { field: ReviewRecipient["field"]; label: string }[] = [
  { field: "to", label: "To" },
  { field: "cc", label: "Cc" },
  { field: "bcc", label: "Bcc" },
];

// Who Send reaches, above the button. An address the conversation doesn't
// have is flagged: the server read the thread, not the agent's fields, and
// Send asks again before it goes to one.
function RecipientsLine({ state }: { state: RecipientsState }) {
  if (state.loading) return <p className="text-[12px] text-muted-foreground">Checking who this goes to…</p>;
  if (state.failed) return <p className="text-[12px] text-amber-200/90">{state.failedMessage ?? "Couldn't check who this goes to."}</p>;
  const all = state.check?.recipients ?? [];
  if (all.length === 0) return null;
  return (
    <div className="flex flex-col gap-1 text-[12px]" aria-label="Recipients">
      {RECIPIENT_FIELDS.map(({ field, label }) => {
        const rows = all.filter((r) => r.field === field);
        if (rows.length === 0) return null;
        return (
          // The chips wrap in a column of their own beside the label, and
          // break-all wraps a long address inside its chip: it stays next
          // to its To or Cc instead of pushing the bar wider than a phone.
          <div key={field} className="flex items-start gap-1.5">
            <span className="w-7 shrink-0 py-0.5 text-muted-foreground">{label}</span>
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
              {rows.map((r) => (
                <span
                  key={`${field}-${r.address}`}
                  className={cn(
                    "min-w-0 break-all rounded-md px-1.5 py-0.5",
                    r.on_thread ? "bg-input/40 text-foreground" : "bg-amber-500/10 text-amber-200 ring-1 ring-inset ring-amber-500/40",
                  )}
                >
                  {r.address}
                  {!r.on_thread && <span className="ml-1 font-medium">· Not on this thread</span>}
                </span>
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
}

function StatusBanner({
  item,
  busy,
  onUndo,
  onResend,
}: {
  item: ReviewItem;
  busy: boolean;
  onUndo: () => void;
  /** A failed send's one-tap retry: Send with what is in the box. */
  onResend?: () => void;
}) {
  switch (item.status) {
    case "pending":
      // Back in front of the owner with a reason: a send that stopped, or an
      // approval elsewhere that added someone new.
      return item.stale_reason ? (
        <Banner tone="amber">
          <span>{item.stale_reason}</span>
        </Banner>
      ) : null;
    case "revising":
      return (
        <Banner tone="amber">
          <Loader2 className="size-3.5 animate-spin" />
          <span>
            Revising{item.decision?.instruction ? `: “${item.decision.instruction}”` : "…"}. The new draft replaces this one when it lands.
          </span>
        </Banner>
      );
    case "queued":
      return (
        <Banner tone="amber">
          <Loader2 className="size-3.5 animate-spin" />
          <span>Sending in a moment.</span>
          <button type="button" disabled={busy} onClick={onUndo} className="ml-auto inline-flex items-center gap-1 rounded-md border border-amber-500/40 px-2 py-0.5 text-[12px] font-medium hover:bg-amber-500/10 disabled:opacity-50">
            <Undo2 className="size-3" /> Undo
          </button>
        </Banner>
      );
    case "sending":
      return (
        <Banner tone="amber">
          <Loader2 className="size-3.5 animate-spin" />
          {agentPosts(item)
            ? `Your agent is posting it${item.decision?.via && item.decision.via !== "azaris" ? ` (approved in ${channelName(item.decision.via)})` : ""}. This page updates when it's live.`
            : "Sending…"}
        </Banner>
      );
    case "stale":
      return (
        <Banner tone="amber">
          <span>{item.stale_reason || "A new message arrived after this draft."} The agent is redrafting; you can still edit or decide.</span>
        </Banner>
      );
    case "failed":
      return (
        <Banner tone="red">
          <span className="min-w-0 flex-1">
            Sending failed{item.result?.error ? `: ${item.result.error.replace(/\.?\s*$/, ".")}` : "."}
          </span>
          <button
            type="button"
            disabled={busy || !onResend}
            onClick={onResend}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-md bg-red-500/15 px-2.5 py-1 text-[12px] font-semibold text-red-100 ring-1 ring-inset ring-red-500/40 transition-colors hover:bg-red-500/25 disabled:opacity-50"
          >
            {busy ? <Loader2 className="size-3 animate-spin" /> : <RotateCcw className="size-3" />} Resend
          </button>
        </Banner>
      );
    case "sent":
      if (markedDone(item)) {
        return (
          <Banner tone="muted">
            <span>
              Marked done{item.sent_at ? ` ${formatWhen(item.sent_at)}` : ""}. Nothing was sent: this workflow has no send action.
            </span>
          </Banner>
        );
      }
      return (
        <Banner tone="green">
          <span>
            Sent{item.sent_at ? ` ${formatWhen(item.sent_at)}` : ""}
            {item.decision?.via && item.decision.via !== "azaris" ? `, approved in ${channelName(item.decision.via)}` : ""}.
            {!item.result?.url && typeof item.result?.provider_ref === "string" && item.result.provider_ref && (
              <span className="ml-1 opacity-80">Message id {item.result.provider_ref}.</span>
            )}
            {item.result?.note && <span className="ml-1">{item.result.note}</span>}
          </span>
          {typeof item.result?.url === "string" && item.result.url && (
            <a href={item.result.url} target="_blank" rel="noreferrer" className="ml-auto inline-flex items-center gap-1 text-[12px] font-medium hover:underline">
              View it <ExternalLink className="size-3" />
            </a>
          )}
        </Banner>
      );
    default:
      return null;
  }
}

/** "telegram" → "Telegram"; "agent" is the agent closing it itself. */
function channelName(via: string): string {
  if (via === "agent") return "your agent";
  return via.charAt(0).toUpperCase() + via.slice(1);
}

function Banner({ tone, children }: { tone: "amber" | "red" | "green" | "muted"; children: React.ReactNode }) {
  const cls =
    tone === "amber"
      ? "border-amber-500/30 bg-amber-500/10 text-amber-200"
      : tone === "red"
        ? "border-red-500/30 bg-red-500/10 text-red-300"
        : tone === "muted"
          ? "border-border bg-muted/30 text-muted-foreground"
          : "border-emerald-500/30 bg-emerald-500/10 text-emerald-300";
  return <div className={cn("mb-4 flex items-center gap-2 rounded-lg border px-3 py-2 text-[13px]", cls)}>{children}</div>;
}
