"use client";

import { type FormEvent, type ReactNode, useRef, useState } from "react";
import { ArrowRight, Check, Loader2 } from "lucide-react";

import { cn } from "@/lib/utils";
import { StepBody, StepButton, StepError, StepFace, StepNote, StepTitle } from "./step-chrome";

// Which AI the agent thinks with. The plans people pay for already are rows
// with one button each. A key billed by use is one line further. What
// is on offer, and what a sign-in does, comes from the product that shows it.

export interface AiPlan {
  id: string;
  name: string;
  /** Which plans count: "Plus, Pro or Business". */
  line: string;
  mark: ReactNode;
  badge?: string;
  /** Signed in, maybe for another agent. */
  signedIn?: boolean;
  /** This agent thinks with it. */
  inUse?: boolean;
  /** What the button says when there is nothing to sign in to. */
  action?: string;
}

export interface AiKey {
  id: string;
  name: string;
  mark: ReactNode;
  placeholder: string;
  /** One is saved already. */
  saved?: boolean;
  inUse?: boolean;
  /** Where to get one, and how it is billed. */
  hint: ReactNode;
}

export function AiStep({
  name,
  face,
  plans,
  keys,
  busy,
  error,
  onPlan,
  onKey,
  onKeyStart,
  onContinue,
  note,
  fallback,
}: {
  name: string;
  face: ReactNode;
  plans: AiPlan[];
  keys: AiKey[];
  /** The plan or key being connected. */
  busy?: string | null;
  error?: string | null;
  /** Sign in to a plan, or use one that is signed in. */
  onPlan: (id: string) => void;
  /** Resolves to what went wrong, or null once it is saved. An empty key uses
   * the one that is saved. */
  onKey: (id: string, key: string) => Promise<string | null>;
  /** Somebody went to the key field to enter this one. */
  onKeyStart?: (id: string) => void;
  /** Goes on to the next step. Without it, connecting is the last thing here. */
  onContinue?: () => void;
  /** Under the button, once something is connected. */
  note?: ReactNode;
  /** In place of the choices while they load or can't be read. */
  fallback?: ReactNode;
}) {
  const inUse = plans.find((p) => p.inUse) ?? keys.find((k) => k.inUse);
  // A key being saved, as with a plan being connected: nothing else can be chosen until the answer is in.
  const [saving, setSaving] = useState(false);
  const [byKey, setByKey] = useState(plans.length === 0 || keys.some((k) => k.inUse));
  return (
    <StepBody wide>
      <StepFace>{face}</StepFace>
      <StepTitle
        className="mt-5"
        title={byKey && !fallback ? "Use an API key" : "Which AI do you already pay for?"}
        sub={
          byKey && !fallback
            ? `You pay for what ${name} uses, straight to the company that makes the AI.`
            : `Sign in to it and ${name} thinks with your plan. ${onContinue ? "Have more than one? Add them all" : "You can add others later"} and switch between models any time.`
        }
      />
      <div className="mt-8 w-full text-left">
        {fallback ?? (
          <>
            {byKey ? (
              <KeyPanel keys={keys} busy={saving} onBusy={setSaving} disabled={!!busy} onKey={onKey} onKeyStart={onKeyStart} />
            ) : (
              <ul className="divide-y divide-black/[0.06] overflow-hidden rounded-2xl border border-black/[0.08] bg-black/[0.015] dark:divide-white/[0.06] dark:border-white/[0.08] dark:bg-white/[0.025]">
                {plans.map((plan) => (
                  <PlanRow key={plan.id} plan={plan} busy={busy === plan.id} disabled={!!busy} onClick={() => onPlan(plan.id)} />
                ))}
              </ul>
            )}
            {/* A plan's: the key form says what went wrong with a key. */}
            {error && (!byKey || plans.length === 0) && (
              <div className="mt-3">
                <StepError>{error}</StepError>
              </div>
            )}
            {keys.length > 0 && plans.length > 0 && (
              <StepNote className="mt-4 text-center">
                {byKey ? "Pay for a plan already? " : inUse || plans.some((p) => p.action) ? "" : "No plan? "}
                <button type="button" disabled={saving || !!busy} onClick={() => setByKey(!byKey)}>
                  {byKey ? "Sign in to it instead" : inUse ? "Use an API key instead" : "Use an API key"}
                </button>
              </StepNote>
            )}
          </>
        )}
      </div>
      {onContinue && inUse && !fallback && (
        <div className="mt-6 flex w-full flex-col items-center gap-3">
          <StepButton onClick={onContinue} disabled={!!busy}>
            Continue
            <ArrowRight />
          </StepButton>
          {note && <p className="text-[12.5px] leading-5 text-muted-foreground">{note}</p>}
        </div>
      )}
    </StepBody>
  );
}

function PlanRow({ plan, busy, disabled, onClick }: { plan: AiPlan; busy: boolean; disabled: boolean; onClick: () => void }) {
  return (
    <li className={cn("flex items-center gap-3.5 px-4 py-3.5 transition-colors", plan.inUse && "bg-primary/[0.07]")}>
      <span aria-hidden className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-black/[0.04] dark:bg-white/[0.06]">
        {plan.mark}
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[14px] font-semibold text-foreground">
          {plan.name}
          {plan.badge && !plan.signedIn && (
            <span className="rounded-full bg-primary/15 px-2 py-px text-[11px] font-medium text-primary">{plan.badge}</span>
          )}
        </span>
        <span className="block text-[12.5px] leading-5 text-muted-foreground">{plan.signedIn && !plan.inUse ? "Signed in" : plan.line}</span>
      </span>
      {plan.inUse ? (
        <span className="flex h-9 shrink-0 items-center gap-1.5 px-2 text-[13px] font-medium text-primary">
          <Check className="size-4" strokeWidth={2.5} />
          In use
        </span>
      ) : (
        <button
          type="button"
          disabled={disabled}
          onClick={onClick}
          aria-label={plan.signedIn || plan.action ? `Use ${plan.name}` : `Sign in to ${plan.name}`}
          className={cn(
            "inline-flex h-9 min-w-20 shrink-0 items-center justify-center rounded-lg px-3.5 text-[13px] font-medium transition-colors disabled:opacity-50",
            plan.signedIn
              ? "text-foreground hover:bg-black/[0.05] dark:hover:bg-white/[0.07]"
              : "border border-black/10 bg-black/[0.03] text-foreground hover:border-primary/60 hover:bg-primary hover:text-primary-foreground dark:border-white/12 dark:bg-white/[0.06]",
          )}
        >
          {busy ? <Loader2 className="size-4 animate-spin" aria-label="Connecting" /> : plan.signedIn ? "Use this" : (plan.action ?? "Sign in")}
        </button>
      )}
    </li>
  );
}

function KeyPanel({
  keys,
  busy,
  onBusy,
  disabled,
  onKey,
  onKeyStart,
}: {
  keys: AiKey[];
  busy: boolean;
  onBusy: (busy: boolean) => void;
  disabled: boolean;
  onKey: (id: string, key: string) => Promise<string | null>;
  onKeyStart?: (id: string) => void;
}) {
  const [id, setId] = useState((keys.find((k) => k.inUse) ?? keys.find((k) => k.saved) ?? keys[0]).id);
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);
  const field = useRef<HTMLInputElement>(null);
  // Choosing one focuses the field before the choice has rendered.
  const current = useRef(id);
  const chosen = keys.find((k) => k.id === id) ?? keys[0];
  const typed = value.trim();
  const usable = typed !== "" || (chosen.saved && !chosen.inUse);

  async function connect(event: FormEvent) {
    event.preventDefault();
    if (busy || disabled || !usable) return;
    onBusy(true);
    setError(null);
    const wrong = await onKey(chosen.id, typed);
    onBusy(false);
    setError(wrong);
    if (!wrong) setValue("");
  }

  return (
    <form
      onSubmit={(event) => void connect(event)}
      className="rounded-2xl border border-black/[0.08] bg-black/[0.015] p-4 dark:border-white/[0.08] dark:bg-white/[0.025]"
    >
      <div role="radiogroup" aria-label="Whose key" className="flex flex-wrap gap-2">
        {keys.map((k) => (
          <button
            key={k.id}
            type="button"
            role="radio"
            aria-checked={k.id === id}
            disabled={busy || disabled}
            onClick={() => {
              current.current = k.id;
              setId(k.id);
              setValue("");
              setError(null);
              field.current?.focus();
            }}
            className={cn(
              "inline-flex h-9 items-center gap-2 rounded-lg border px-3 text-[13px] font-medium transition-colors disabled:opacity-50",
              k.id === id
                ? "border-primary/60 bg-primary/[0.09] text-foreground"
                : "border-black/[0.08] text-muted-foreground hover:text-foreground dark:border-white/[0.08] dark:hover:border-white/20",
            )}
          >
            <span aria-hidden>{k.mark}</span>
            {k.name}
          </button>
        ))}
      </div>
      <div className="mt-3 flex gap-2">
        <input
          ref={field}
          type="password"
          value={value}
          onFocus={() => onKeyStart?.(current.current)}
          onChange={(event) => setValue(event.target.value)}
          placeholder={chosen.saved ? "Saved. Paste a new one to replace it" : chosen.placeholder}
          aria-label="API key"
          autoComplete="off"
          spellCheck={false}
          maxLength={8192}
          className="h-10 min-w-0 flex-1 rounded-lg border border-black/10 bg-white px-3 font-mono text-base text-foreground outline-none transition-colors placeholder:text-muted-foreground/50 focus:border-primary/60 sm:text-[13px] dark:border-white/10 dark:bg-black/30"
        />
        <button
          type="submit"
          disabled={busy || disabled || !usable}
          className="inline-flex h-10 min-w-22 shrink-0 items-center justify-center rounded-lg bg-primary px-4 text-[13px] font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-45"
        >
          {busy ? <Loader2 className="size-4 animate-spin" aria-label="Connecting" /> : chosen.inUse && !typed ? "In use" : "Connect"}
        </button>
      </div>
      <p className="mt-2 text-[12px] leading-5 text-muted-foreground [&_a]:text-foreground/85 [&_a]:underline [&_a]:underline-offset-2">{chosen.hint}</p>
      {error && (
        <div className="mt-3">
          <StepError>{error}</StepError>
        </div>
      )}
    </form>
  );
}
