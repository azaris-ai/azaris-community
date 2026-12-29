"use client";

// Agent settings → AI model, in its parts: the plans an agent can run on,
// the owner's own keys as one quiet line, and the model row with what goes
// with it. Which plans and keys there are, who may use them and what a
// sign-in does is the product's; so is anything it sells beside them.

import { useRef, useState, type ReactNode } from "react";
import { KeyRound, Loader2, Plus, TriangleAlert, Users } from "lucide-react";

import { Menu, MenuItem } from "@/app/_components/ui/menu";
import { cn } from "@/lib/utils";
import { SettingSwitch } from "./setting-row";

export const SETTINGS_BUTTON =
  "inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg border border-border bg-input/30 px-3 text-[13px] font-medium text-foreground transition-colors hover:bg-muted/40 disabled:pointer-events-none disabled:opacity-40";
export const SETTINGS_BUTTON_SM =
  "inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-border bg-input/30 px-2.5 text-[12.5px] font-medium text-foreground transition-colors hover:bg-muted/40 disabled:pointer-events-none disabled:opacity-40";
export const SETTINGS_LINK =
  "inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg px-1.5 text-[12.5px] font-medium text-muted-foreground transition-colors hover:text-foreground disabled:pointer-events-none disabled:opacity-40";
/** The box a source stands in. */
export const SOURCE_CARD = "flex min-h-[9.5rem] flex-col gap-1.5 rounded-xl border bg-input/20 p-4";

/** A company's mark on the white tile every source has: a source's `mark`. */
export function SourceMark({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <span className={cn("flex size-8 shrink-0 items-center justify-center rounded-lg bg-white text-neutral-900", className)}>
      {children}
    </span>
  );
}

/** Status reads as a plain green word, trouble as an amber one. */
export function SourceState({ connected, expired }: { connected: boolean; expired?: boolean }) {
  if (connected && expired) return <span className="text-[12px] font-semibold text-amber-300">Sign-in expired</span>;
  if (connected) return <span className="text-[12px] font-semibold text-emerald-300">Connected</span>;
  return <span className="text-[12px] font-medium text-muted-foreground">Not connected</span>;
}

/** The ChatGPT plan: the one with a card of its own, because it shows how
 * much of it is left. */
export function ChatGPTPlanCard({
  mark,
  connected,
  expired,
  account,
  plan,
  viaHost,
  attention,
  offered,
  usage,
  actions,
  busy,
  unavailable,
  onConnect,
  onDisconnect,
}: {
  mark: ReactNode;
  connected: boolean;
  /** The sign-in is no longer accepted. `usage` then says what to do. */
  expired?: boolean;
  account?: string | null;
  /** "Personal · Pro", so an owner in two workspaces sees which one it is. */
  plan?: string | null;
  /** It is the main agent's sign-in, and managed there. */
  viaHost?: boolean;
  /** An amber border: something needs the owner. */
  attention?: boolean;
  /** What connecting it does, while it isn't. */
  offered: ReactNode;
  /** The card's middle: meters, or what is wrong. */
  usage?: ReactNode;
  /** Buttons before Switch account and Disconnect. */
  actions?: ReactNode;
  busy?: boolean;
  unavailable?: boolean;
  onConnect: () => void;
  onDisconnect: () => void;
}) {
  const dead = connected && Boolean(expired);
  return (
    <section aria-label="ChatGPT plan" className={cn(SOURCE_CARD, attention ? "border-amber-500/35" : "border-border")}>
      <div className="flex items-center gap-2.5">
        {mark}
        <p className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-[14px] font-semibold text-foreground">
          ChatGPT plan
          <SourceState connected={connected} expired={expired} />
          {connected && !dead && plan && (
            <span className="rounded-md border border-border px-1.5 text-[11px] font-semibold leading-5 text-muted-foreground">
              {plan}
            </span>
          )}
        </p>
      </div>
      {connected ? (
        <>
          {dead ? null : account ? (
            <p className="text-[12.5px] text-muted-foreground">
              Signed in as <span className="text-foreground">{account}</span>
              {viaHost ? " on your main agent" : ""}
            </p>
          ) : viaHost ? (
            <p className="text-[12.5px] text-muted-foreground">Signed in on your main agent</p>
          ) : null}
          {usage ?? <p className="text-[12.5px] text-muted-foreground">GPT models run on your plan.</p>}
          <div className="mt-auto flex flex-wrap items-center gap-2 pt-2">
            {actions}
            {/* Signing in again swaps the account or workspace (Personal ↔
                Business) in one step, keeping the model. */}
            {!dead && !viaHost && (
              <button type="button" disabled={busy} onClick={onConnect} className={SETTINGS_BUTTON_SM}>
                Switch account
              </button>
            )}
            {!dead && (
              <button
                type="button"
                disabled={busy || viaHost}
                onClick={onDisconnect}
                title={viaHost ? "Disconnect it from your main agent's settings." : undefined}
                className={SETTINGS_BUTTON_SM}
              >
                Disconnect
              </button>
            )}
          </div>
        </>
      ) : (
        <>
          {offered}
          <div className="mt-auto flex items-center gap-2 pt-2">
            <button type="button" disabled={busy || unavailable} onClick={onConnect} className={SETTINGS_BUTTON_SM}>
              Connect ChatGPT
            </button>
          </div>
        </>
      )}
    </section>
  );
}

/** Any other source as one slim row: most owners don't have it, so it says
 * what it is and offers the sign-in without taking a card's room. */
export function PlanRow({
  mark,
  title,
  state,
  className,
  children,
  actions,
}: {
  mark: ReactNode;
  title: string;
  state: ReactNode;
  className?: string;
  /** What it does for the owner, now or once it is connected. */
  children: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <section
      aria-label={title}
      className={cn("flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-border bg-input/20 px-4 py-3", className)}
    >
      {mark}
      <div className="min-w-0 flex-1 basis-48">
        <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[14px] font-semibold text-foreground">
          {title}
          {state}
        </p>
        <p className="text-[12.5px] leading-5 text-muted-foreground">{children}</p>
      </div>
      {actions && <div className="flex items-center gap-2">{actions}</div>}
    </section>
  );
}

// --- how much of a plan is left ---------------------------------------------

/** One window of a plan: "This week · 61% used · resets Sun 8:30 PM". */
export function UsageMeter({ name, used, note, dim }: { name: string; used: number; note?: string; dim?: boolean }) {
  const width = Math.max(0, Math.min(100, used));
  return (
    <div>
      <div className="flex items-baseline justify-between gap-3 text-[12px] text-muted-foreground">
        <span>{name}</span>
        <span>
          <span className="font-medium text-foreground">{used >= 100 ? "Used up" : `${Math.round(used)}% used`}</span>
          {note ? ` · ${note}` : ""}
        </span>
      </div>
      <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-muted/40">
        <div
          className={cn(
            "h-full rounded-full transition-[width]",
            width >= 90 ? "bg-red-400" : width >= 70 ? "bg-amber-400" : "bg-primary",
            dim && "opacity-55",
          )}
          style={{ width: `${width}%` }}
        />
      </div>
    </div>
  );
}

/** How fresh the reading is: "Live · checked just now · …" or "As of 14 min
 * ago · Refresh · …". */
export function UsageAge({
  live,
  age,
  refreshing,
  onRefresh,
  children,
}: {
  live: boolean;
  age: string;
  refreshing: boolean;
  onRefresh: () => void;
  children?: ReactNode;
}) {
  if (live) {
    return (
      <p className="text-[11.5px] text-muted-foreground/70">
        Live · checked {age || "just now"} · {children}
      </p>
    );
  }
  return (
    <p className="flex flex-wrap items-center gap-x-1 text-[11.5px] text-muted-foreground/70">
      <span>As of {age || "a moment ago"} ·</span>
      <button
        type="button"
        disabled={refreshing}
        onClick={onRefresh}
        className="inline-flex items-center gap-1 text-primary hover:underline disabled:opacity-60"
      >
        {refreshing ? <Loader2 className="size-3 animate-spin" /> : null}
        Refresh
      </button>
      {children && <span>· {children}</span>}
    </p>
  );
}

/** Banked resets, in words. */
export const bankedResets = (count: number) =>
  count > 0 ? `${count} usage ${count === 1 ? "reset" : "resets"} banked` : "no usage resets banked";

export function AlertLine({ children }: { children: ReactNode }) {
  return (
    <p className="flex items-start gap-1.5 text-[12.5px] leading-5 text-amber-300">
      <TriangleAlert className="mt-1 size-3.5 shrink-0" />
      <span>{children}</span>
    </p>
  );
}

/** The card's middle once OpenAI turns the sign-in down. */
export function ExpiredSignIn({ account, children }: { account?: string | null; children: ReactNode }) {
  return (
    <>
      <p className="text-[12.5px] leading-5 text-muted-foreground">
        {account ? (
          <>
            <span className="text-foreground">{account}</span> ·{" "}
          </>
        ) : null}
        OpenAI no longer accepts this sign-in. It happens after long idle stretches or a password change.
      </p>
      <AlertLine>{children}</AlertLine>
    </>
  );
}

// --- the owner's own keys ---------------------------------------------------

export interface OwnKey {
  id: string;
  /** "Claude key" */
  label: string;
  icon?: ReactNode;
  /** Said after a key on file. */
  note?: string;
}

/** One quiet line: a key for a model the owner would rather bill themselves.
 * A key on file shows with Remove. */
export function KeysLine({
  onFile,
  offered,
  companies,
  busy,
  onAdd,
  onRemove,
}: {
  onFile: readonly OwnKey[];
  offered: readonly OwnKey[];
  /** Whose keys it takes: "Claude, xAI or OpenRouter". */
  companies: string;
  busy?: boolean;
  onAdd: (id: string) => void;
  onRemove: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-1 text-[13px] text-muted-foreground">
      <span className="flex min-w-0 flex-1 items-start gap-2.5">
        <KeyRound className="mt-0.5 size-3.5 shrink-0" />
        {onFile.length === 0 ? (
          <span>
            <span className="font-medium text-foreground">Your own keys</span> · {companies}, for a model you&apos;d rather bill
            yourself
          </span>
        ) : (
          <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
            {onFile.map((key) => (
              <span key={key.id} className="inline-flex items-center gap-1.5">
                <span className="font-medium text-foreground">{key.label}</span> on file
                {key.note ? <span className="text-muted-foreground/70">({key.note})</span> : null}
                <button
                  type="button"
                  disabled={busy}
                  aria-label={`Remove the ${key.label}`}
                  onClick={() => onRemove(key.id)}
                  className={SETTINGS_LINK}
                >
                  Remove
                </button>
              </span>
            ))}
          </span>
        )}
      </span>
      {offered.length > 0 && (
        <>
          <button
            ref={anchor}
            type="button"
            aria-haspopup="menu"
            aria-expanded={open}
            disabled={busy}
            onClick={() => setOpen((v) => !v)}
            className={cn(SETTINGS_BUTTON_SM, "ml-auto")}
          >
            <Plus className="size-3.5" />
            Add a key
          </button>
          <Menu open={open} onOpenChange={setOpen} anchorRef={anchor} className="w-56">
            {offered.map((key) => (
              <MenuItem
                key={key.id}
                onSelect={() => {
                  setOpen(false);
                  onAdd(key.id);
                }}
                icon={key.icon}
              >
                {key.label}
              </MenuItem>
            ))}
          </Menu>
        </>
      )}
    </div>
  );
}

// --- the model --------------------------------------------------------------

/** The model as one row: the picker, saving on pick, with where it bills
 * beside it and what else can be done with the choice. */
export function ModelRow({
  agentName,
  picker,
  billing,
  children,
}: {
  agentName: string;
  picker: ReactNode;
  billing: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-1">
      <span className="text-[13px] text-muted-foreground">{agentName} thinks with</span>
      <div className="flex w-full max-w-xs @xl:w-64">{picker}</div>
      <span className="text-[12.5px] text-muted-foreground">{billing}</span>
      {children}
    </div>
  );
}

/** The same connection and model for every agent, once. The explanation
 * lives in the tooltip and the toast, not in a panel. */
export function UseForAllButton({
  busy,
  disabled,
  count,
  onClick,
}: {
  busy: boolean;
  disabled: boolean;
  count: number;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      disabled={busy || disabled}
      onClick={onClick}
      title={`Copy this provider, its connection and model to all ${count} agents, replacing their current settings. Running agents restart.`}
      className={SETTINGS_LINK}
    >
      {busy ? <Loader2 className="size-3.5 animate-spin" /> : <Users className="size-3.5" />}
      {busy ? "Applying to all agents..." : `Use for all ${count} agents`}
    </button>
  );
}

export function FastModeRow({
  on,
  cost = "Uses more of your ChatGPT allowance — 2.5× credits with GPT-6 Astra.",
  disabled,
  onToggle,
}: {
  on: boolean;
  cost?: string;
  disabled?: boolean;
  onToggle: () => void;
}) {
  return (
    <div className="flex items-center justify-between gap-4 rounded-xl border border-border bg-input/20 p-3">
      <div>
        <p className="text-[13px] font-medium text-foreground">Fast mode</p>
        <p id="fast-mode-description" className="mt-1 text-[12px] leading-5 text-muted-foreground">
          Faster responses on supported models. {cost}
        </p>
      </div>
      <SettingSwitch label="Fast mode" describedBy="fast-mode-description" on={on} disabled={disabled} onToggle={onToggle} />
    </div>
  );
}

/** How hard the agent's model thinks on every turn: in chat, on its channels
 * and in its routines. Saved on pick. */
export function EffortRow<Value extends string>({
  agentName,
  uses,
  value,
  choices,
  saving,
  disabled,
  onChoose,
}: {
  agentName: string;
  /** What more effort uses more of: "plan or credits". */
  uses: string;
  value: Value;
  choices: readonly { value: Value; label: string }[];
  /** The one being saved. */
  saving?: Value | null;
  disabled?: boolean;
  onChoose: (value: Value) => void;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3 rounded-xl border border-border bg-input/20 p-3">
      <div className="min-w-0 flex-1 basis-60">
        <p id="effort-label" className="text-[13px] font-medium text-foreground">
          Effort
        </p>
        <p id="effort-description" className="mt-1 text-[12px] leading-5 text-muted-foreground">
          How hard {agentName} thinks before acting. Higher is better on complex work but slower, and uses more of your {uses}.
        </p>
      </div>
      <div
        role="radiogroup"
        aria-labelledby="effort-label"
        aria-describedby="effort-description"
        className="inline-flex max-w-full shrink-0 rounded-lg border border-border bg-input/30 p-0.5"
      >
        {choices.map((choice) => (
          <button
            key={choice.label}
            type="button"
            role="radio"
            aria-checked={value === choice.value}
            disabled={disabled || (saving !== null && saving !== undefined)}
            onClick={() => onChoose(choice.value)}
            className={cn(
              "inline-flex h-7 items-center gap-1 rounded-md px-2.5 text-[12px] font-medium transition-colors disabled:opacity-60",
              value === choice.value ? "bg-muted text-foreground" : "text-muted-foreground hover:text-foreground",
            )}
          >
            {saving === choice.value ? <Loader2 className="size-3 animate-spin" /> : null}
            {choice.label}
          </button>
        ))}
      </div>
    </div>
  );
}

/** What went wrong with the connection, over the rest. */
export function SettingsError({ children }: { children: ReactNode }) {
  return (
    <div role="alert" className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-[13px] text-red-300">
      {children}
    </div>
  );
}
