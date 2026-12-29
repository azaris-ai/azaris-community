"use client";

// The dialogs that connect an AI model, in their parts: sign in to a plan
// with a one-time code, or paste a key. Asking for the code, watching for
// the approval and saving what comes of it are the product's.

import { useId, useState, type FormEvent, type ReactNode } from "react";
import { Check, Copy, ExternalLink, KeyRound, Loader2 } from "lucide-react";

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/app/_components/ui/dialog";
import { SETTINGS_BUTTON, SettingsError } from "./ai-model-parts";

export const PRIMARY_BUTTON =
  "inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg bg-primary px-3 text-[13px] font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:pointer-events-none disabled:opacity-50";
const QUIET_LINK =
  "inline-flex items-center gap-1.5 text-[13px] text-muted-foreground underline underline-offset-2 transition-colors hover:text-foreground";
const FIELD =
  "h-10 w-full rounded-lg border border-border bg-background px-3 font-mono text-[13px] text-foreground outline-none transition-colors placeholder:text-muted-foreground/40 focus:border-primary/60 pointer-coarse:text-[16px]";

/** Where ChatGPT users turn on "Device code authorization for Codex": off by
 * default, and with it off OpenAI's device page shows an error instead of
 * the code box. */
export const CHATGPT_SECURITY_SETTINGS_URL = "https://chatgpt.com/security-settings";

export function StepList({ children }: { children: ReactNode }) {
  return <ol className="mt-4 space-y-5">{children}</ol>;
}

export function Step({ index, title, children }: { index: number; title: string; children: ReactNode }) {
  return (
    <li className="flex gap-3">
      <div className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-border bg-muted/30 text-[11px] font-semibold text-muted-foreground">
        {index}
      </div>
      <div className="min-w-0 flex-1 space-y-2">
        <p className="text-[13px] font-medium text-foreground">{title}</p>
        {children}
      </div>
    </li>
  );
}

/** Opens a company's own page beside this one. `quiet` once it is no longer
 * the next thing to do. */
export function StepLink({
  href,
  quiet,
  onClick,
  children,
}: {
  href: string;
  quiet?: boolean;
  onClick?: () => void;
  children: ReactNode;
}) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" onClick={onClick} className={quiet ? QUIET_LINK : PRIMARY_BUTTON}>
      {!quiet && <ExternalLink className="size-3.5" />}
      {children}
    </a>
  );
}

/** In place of the steps while they are fetched, or a way to ask again. */
export function StepsPending({ waiting, text, onRetry }: { waiting: boolean; text: string; onRetry: () => void }) {
  return (
    <li className="flex items-center gap-2 pl-9 text-[12px] text-muted-foreground" role={waiting ? "status" : undefined}>
      {waiting ? (
        <>
          <Loader2 className="size-3.5 animate-spin" />
          {text}
        </>
      ) : (
        <button type="button" onClick={onRetry} className={PRIMARY_BUTTON}>
          Try again
        </button>
      )}
    </li>
  );
}

export function WaitingForApproval() {
  return (
    <li
      role="status"
      className="flex items-center gap-2 rounded-lg border border-border/60 bg-muted/10 px-3 py-2.5 text-[12px] text-muted-foreground"
    >
      <Loader2 className="size-3.5 shrink-0 animate-spin" />
      Waiting for approval — this finishes automatically once you approve.
    </li>
  );
}

export function DeviceCode({ code }: { code: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex items-center gap-2">
      <span className="inline-block select-all rounded-xl border border-border bg-background px-4 py-2.5 font-mono text-xl font-semibold tracking-[0.2em] text-foreground">
        {code}
      </span>
      <button
        type="button"
        aria-label="Copy code"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(code);
            setCopied(true);
            window.setTimeout(() => setCopied(false), 1500);
          } catch {
            // The clipboard is blocked. The code can still be selected.
          }
        }}
        className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-border bg-input/30 text-muted-foreground transition-colors hover:bg-muted/40 hover:text-foreground"
      >
        {copied ? <Check className="size-4 text-primary" /> : <Copy className="size-4" />}
      </button>
    </div>
  );
}

export interface DeviceSignIn {
  userCode: string;
  verificationUrl: string;
}

/**
 * ChatGPT's sign-in. A first-timer starts with the thing people hit blind:
 * OpenAI's device page errors out unless the ChatGPT account has device
 * codes switched on, so step 1 is that settings button, and the code stays
 * hidden until it has been clicked. An owner who has signed in before has
 * the switch on already: they get the code first and the device page second,
 * with the switch behind a quiet "Code not working?" link in case it was
 * turned off since.
 */
export function ChatGPTDeviceSteps({
  connectedBefore,
  toggleHelp,
  securityOpened,
  device,
  submitting,
  picture,
  onSecurityClick,
  onToggleHelp,
  onRetry,
}: {
  connectedBefore: boolean;
  toggleHelp: boolean;
  securityOpened: boolean;
  device: DeviceSignIn | null;
  submitting: boolean;
  /** The bottom of ChatGPT's security settings, with the switch to turn on:
   * shown instead of told. */
  picture: ReactNode;
  onSecurityClick: () => void;
  onToggleHelp: () => void;
  onRetry: () => void;
}) {
  const toggleFirst = !connectedBefore;
  const codeIndex = toggleFirst ? 2 : 1;
  const toggleStep = (
    <>
      {picture}
      <StepLink href={CHATGPT_SECURITY_SETTINGS_URL} quiet={securityOpened || !toggleFirst} onClick={onSecurityClick}>
        Open ChatGPT Security Settings
      </StepLink>
    </>
  );
  return (
    <StepList>
      {toggleFirst && (
        <Step index={1} title="Turn on device codes for Codex">
          {toggleStep}
        </Step>
      )}
      {toggleFirst && !securityOpened ? null : !device ? (
        <StepsPending waiting={submitting} text="Getting your one-time code from OpenAI..." onRetry={onRetry} />
      ) : (
        <>
          {/* Code first, then the page that asks for it: copying before the
              tab switch beats flipping back for it. */}
          <Step index={codeIndex} title="Copy this one-time code">
            <DeviceCode code={device.userCode} />
            {!toggleFirst && (
              <div className="space-y-3 text-[12px] text-muted-foreground">
                <button
                  type="button"
                  onClick={onToggleHelp}
                  aria-expanded={toggleHelp}
                  className="inline-flex items-center gap-1 text-left underline underline-offset-2 transition-colors hover:text-foreground"
                >
                  Code not working? Turn on device codes in ChatGPT
                </button>
                {toggleHelp && (
                  <div className="space-y-2 rounded-lg border border-border/60 bg-muted/10 p-3">
                    <p>
                      OpenAI&apos;s device page only works while &ldquo;Enable device code authorization for Codex&rdquo; is on,
                      at the bottom of ChatGPT&apos;s security settings.
                    </p>
                    {toggleStep}
                  </div>
                )}
              </div>
            )}
          </Step>
          <Step index={codeIndex + 1} title="Open OpenAI's device page and enter it">
            <StepLink href={device.verificationUrl}>Connect Codex</StepLink>
            {/* One login can hold a personal plan and a Business workspace. */}
            <p className="mt-2 text-[12px] leading-5 text-muted-foreground">
              Have Personal and Business workspaces? OpenAI asks which one to use. Pick the one whose allowance you want.
            </p>
          </Step>
          <WaitingForApproval />
        </>
      )}
    </StepList>
  );
}

/** xAI's sign-in. There is no switch to turn on first, so the code is asked
 * for as the dialog opens. */
export function GrokDeviceSteps({
  device,
  starting,
  onRetry,
}: {
  device: DeviceSignIn | null;
  starting: boolean;
  onRetry: () => void;
}) {
  return (
    <StepList>
      {!device ? (
        <StepsPending waiting={starting} text="Getting your one-time code from xAI..." onRetry={onRetry} />
      ) : (
        <>
          <Step index={1} title="Copy this one-time code">
            <DeviceCode code={device.userCode} />
          </Step>
          <Step index={2} title="Open xAI and approve the sign-in">
            <StepLink href={device.verificationUrl}>Open xAI</StepLink>
            <p className="text-[12px] text-muted-foreground/80">If xAI asks for a code, enter the one above.</p>
          </Step>
          <WaitingForApproval />
        </>
      )}
    </StepList>
  );
}

/** ChatGPT's sign-in for apps on the owner's own computer: one button, and
 * the browser comes back by itself. A browser on another computer can't, so
 * the address it ends up at can be pasted. */
export function ChatGPTSignIn({
  link,
  starting,
  known,
  mark,
  onOther,
  onAddress,
  onRetry,
}: {
  /** Where to sign in, once it is known. */
  link: string | null;
  starting: boolean;
  /** The account it was signed in to before. */
  known?: string;
  /** OpenAI's mark, for the button. */
  mark: ReactNode;
  /** Signs in to a different account than `known`. */
  onOther: () => void;
  /** Resolves to what is wrong with the address, or null. */
  onAddress: (address: string) => Promise<string | null>;
  onRetry: () => void;
}) {
  const id = useId();
  const [opened, setOpened] = useState(false);
  const [elsewhere, setElsewhere] = useState(false);
  const [address, setAddress] = useState("");
  const [sending, setSending] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  async function send(event: FormEvent) {
    event.preventDefault();
    if (sending || !address.trim()) return;
    setSending(true);
    setProblem(null);
    setProblem(await onAddress(address.trim()));
    setSending(false);
  }

  if (!link) {
    return (
      <ul className="mt-4">
        <StepsPending waiting={starting} text="Getting ready..." onRetry={onRetry} />
      </ul>
    );
  }
  return (
    <div className="mt-4 space-y-4">
      <a
        href={link}
        target="_blank"
        rel="noopener noreferrer"
        onClick={() => setOpened(true)}
        className="flex h-11 w-full items-center justify-center gap-2.5 rounded-lg border border-foreground/25 bg-background text-[14px] font-medium text-foreground transition-colors hover:bg-muted/40"
      >
        {mark}
        Continue with ChatGPT
      </a>
      {known && !opened && (
        <p className="text-center text-[12px] text-muted-foreground">
          Signs in as <span className="text-foreground">{known}</span>.{" "}
          <button type="button" onClick={onOther} className="text-[12px] text-muted-foreground underline underline-offset-2 transition-colors hover:text-foreground">
            Use a different account
          </button>
        </p>
      )}
      {opened && (
        <p role="status" className="flex items-center justify-center gap-2 text-[12px] text-muted-foreground">
          <Loader2 className="size-3.5 shrink-0 animate-spin" />
          Waiting for you to finish in the browser
        </p>
      )}
      {!elsewhere ? (
        <p className="text-center">
          <button type="button" onClick={() => setElsewhere(true)} aria-expanded={false} className="text-[12px] text-muted-foreground underline underline-offset-2 transition-colors hover:text-foreground">
            Is your browser on another computer?
          </button>
        </p>
      ) : (
        <form onSubmit={(event) => void send(event)} className="space-y-2 rounded-lg border border-border/60 bg-muted/10 p-3">
          <label htmlFor={`${id}-address`} className="block text-[12px] leading-5 text-muted-foreground">
            After you sign in, the browser shows a page that can&apos;t be reached. Copy its whole address and paste it here.
          </label>
          <div className="flex gap-2">
            <input
              id={`${id}-address`}
              autoComplete="off"
              spellCheck={false}
              maxLength={8192}
              value={address}
              onChange={(event) => setAddress(event.target.value)}
              placeholder="http://127.0.0.1:3210/auth/callback?code=…"
              className={FIELD}
            />
            <button type="submit" disabled={sending || !address.trim()} className={SETTINGS_BUTTON + " h-10"}>
              {sending && <Loader2 className="size-3.5 animate-spin" />}
              Finish
            </button>
          </div>
          {problem && <SettingsError>{problem}</SettingsError>}
        </form>
      )}
    </div>
  );
}

/** Once, after the first sign-in: whose allowance the app uses from now on. */
export function PlanInUse({ manageHref, onClose }: { manageHref: string; onClose: () => void }) {
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>You&apos;re using your ChatGPT plan</DialogTitle>
          <DialogDescription>
            What your agents do counts toward your plan&apos;s limits, also while you are away. ChatGPT shows how much is left, and
            can set a limit just for Azaris.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <a href={manageHref} target="_blank" rel="noopener noreferrer" className={SETTINGS_BUTTON}>
            Manage usage
          </a>
          <button type="button" autoFocus onClick={onClose} className={PRIMARY_BUTTON}>
            Got it
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** ChatGPT's Free plan signs in and then can't run an agent. */
export function FreePlanNote({ children }: { children: ReactNode }) {
  return (
    <div
      role="alert"
      className="mt-4 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-[12px] text-amber-900 dark:text-amber-200"
    >
      <p className="font-medium">Your ChatGPT plan doesn&apos;t include Codex.</p>
      {children}
    </div>
  );
}

/** The box around a connection: its title, what it is for, the steps, what
 * went wrong, and a way out. */
export function ConnectBox({
  title,
  description,
  busy,
  error,
  onClose,
  children,
}: {
  title: string;
  description: ReactNode;
  /** Something is being saved: the box stays. */
  busy?: boolean;
  error?: ReactNode;
  onClose: () => void;
  children: ReactNode;
}) {
  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        {children}
        {error && <div className="mt-4">{typeof error === "string" ? <SettingsError>{error}</SettingsError> : error}</div>}
        <DialogFooter>
          <button type="button" onClick={onClose} disabled={busy} className={SETTINGS_BUTTON}>
            Cancel
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Paste a key. Drawn only while it is open. */
export function ApiKeyDialog({
  title,
  note,
  placeholder,
  hint,
  asksModel = false,
  onClose,
  onSubmit,
}: {
  /** "Claude": the dialog connects it. */
  title: string;
  /** Where the key is kept. */
  note: string;
  placeholder?: string;
  /** Where to get one, and what it costs. */
  hint?: ReactNode;
  /** An endpoint of the owner's own: only they know what its model is called. */
  asksModel?: boolean;
  onClose: () => void;
  /** Resolves to what went wrong, or null. */
  onSubmit: (key: string, model: string) => Promise<string | null>;
}) {
  const id = useId();
  const [key, setKey] = useState("");
  const [model, setModel] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ready = Boolean(key.trim()) && (!asksModel || Boolean(model.trim()));

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (submitting || !ready) return;
    setSubmitting(true);
    setError(null);
    const problem = await onSubmit(key.trim(), model.trim());
    setSubmitting(false);
    if (problem) setError(problem);
    else onClose();
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !submitting && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Connect {title}</DialogTitle>
          <DialogDescription>{note}</DialogDescription>
        </DialogHeader>
        <form onSubmit={(event) => void submit(event)}>
          <div className="mt-4 grid gap-2">
            <label htmlFor={`${id}-key`} className="text-[12px] font-medium text-muted-foreground">
              API key
            </label>
            <input
              id={`${id}-key`}
              type="password"
              autoFocus
              autoComplete="off"
              spellCheck={false}
              maxLength={8192}
              value={key}
              onChange={(event) => setKey(event.target.value)}
              placeholder={placeholder}
              className={FIELD}
            />
            {hint && <p className="text-[12px] text-muted-foreground/80">{hint}</p>}
            {asksModel && (
              <>
                <label htmlFor={`${id}-model`} className="mt-2 text-[12px] font-medium text-muted-foreground">
                  Model ID
                </label>
                <input
                  id={`${id}-model`}
                  autoComplete="off"
                  spellCheck={false}
                  maxLength={200}
                  value={model}
                  onChange={(event) => setModel(event.target.value)}
                  placeholder="As your server names it"
                  className={FIELD}
                />
              </>
            )}
          </div>
          {error && (
            <div className="mt-4">
              <SettingsError>{error}</SettingsError>
            </div>
          )}
          <DialogFooter>
            <button type="button" onClick={onClose} disabled={submitting} className={SETTINGS_BUTTON}>
              Cancel
            </button>
            <button type="submit" disabled={submitting || !ready} className={PRIMARY_BUTTON}>
              {submitting ? <Loader2 className="size-3.5 animate-spin" /> : <KeyRound className="size-3.5" />}
              Connect
            </button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
