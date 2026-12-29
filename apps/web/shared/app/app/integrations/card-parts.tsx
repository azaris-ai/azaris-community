"use client";

import { type ReactNode, useId, useState } from "react";
import { CheckCircle2, ChevronDown, ExternalLink } from "lucide-react";
import { ProviderIcon } from "@azaris/ui/provider-icon";

import { cn } from "@/lib/utils";

// The pieces an app's card is made of: its header, its fields, the notices
// over them, the buttons under them and the guide that opens. Every card in
// Integrations and Ways to talk looks the same because it uses these.

export const inputCls =
  "h-9 w-full rounded-lg border border-border bg-background px-3 text-sm text-foreground outline-none transition-colors placeholder:text-muted-foreground/50 focus:border-primary/60 disabled:opacity-50";

const problemCls = "border-red-500/50 focus:border-red-500/60";

const small = "inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-[12px] font-medium transition-colors disabled:pointer-events-none disabled:opacity-50";
const normal = "inline-flex h-9 items-center gap-1.5 rounded-lg text-[13px] font-medium transition-colors disabled:pointer-events-none disabled:opacity-50";
const danger = "border border-border bg-input/30 text-foreground hover:border-red-500/40 hover:bg-red-500/10 hover:text-red-300";

/** A card's buttons and the links that look like them. */
export const cardButton = {
  primary: cn(normal, "bg-primary px-3.5 text-primary-foreground hover:bg-primary/90"),
  plain: cn(normal, "border border-border bg-input/30 px-3 text-foreground hover:border-primary/40"),
  danger: cn(normal, danger, "px-3"),
  smallPrimary: cn(small, "bg-primary text-primary-foreground hover:bg-primary/90"),
  smallPlain: cn(small, "border border-border text-foreground hover:bg-muted/40"),
  smallDanger: cn(small, danger),
  /** Words that do something. */
  link: "text-primary underline underline-offset-2 hover:text-primary/80 disabled:opacity-50",
};

/** Keeps for a stored secret, in the hint and in the empty field. */
export const STORED_HINT = "Stored — leave blank to keep";
export const UNCHANGED = "•••••••• (unchanged)";

/** The logo, the name with what state it is in, and one line about it. */
export function CardHeader({
  logo,
  mark,
  name,
  pill,
  children,
}: {
  logo?: string;
  /** Shown where there is no logo. */
  mark?: ReactNode;
  name: string;
  pill?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="flex items-center gap-4 pr-6">
      <ProviderIcon src={logo} alt={name} className="size-10 shrink-0 rounded-xl object-contain" fallback={mark ?? <LogoLetter name={name} />} />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-base font-semibold text-foreground">{name}</h3>
          {pill}
        </div>
        {children && <p className="mt-0.5 text-[13px] leading-5 text-muted-foreground">{children}</p>}
      </div>
    </div>
  );
}

/** Stands in for a logo there is none of. */
export function LogoLetter({ name, className = "size-10 rounded-xl" }: { name: string; className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn("flex shrink-0 items-center justify-center bg-muted text-sm font-semibold text-muted-foreground", className)}
    >
      {name.trim().slice(0, 1).toUpperCase()}
    </span>
  );
}

const pillTones = {
  good: "border-emerald-500/40 bg-emerald-500/10 text-emerald-300",
  bad: "border-red-500/40 bg-red-500/10 text-red-300",
  warn: "border-amber-500/40 bg-amber-500/10 text-amber-300",
  quiet: "border-border bg-muted/40 text-muted-foreground",
};

export function Pill({ tone, children }: { tone: keyof typeof pillTones; children: ReactNode }) {
  return <span className={cn("rounded-full border px-2 py-0.5 text-[11px] font-medium", pillTones[tone])}>{children}</span>;
}

const noticeTones = {
  good: "border-emerald-500/30 bg-emerald-500/10 text-emerald-300",
  bad: "border-red-500/30 bg-red-500/10 text-red-300",
  warn: "border-amber-500/30 bg-amber-500/10 text-amber-300",
  quiet: "border-border bg-muted/20 text-muted-foreground",
};

/** A box that says how something went, or what to know first. */
export function Notice({
  tone,
  icon = tone === "good" ? <CheckCircle2 className="size-4" /> : null,
  className,
  children,
}: {
  tone: keyof typeof noticeTones;
  icon?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div
      role={tone === "bad" ? "alert" : tone === "good" ? "status" : undefined}
      className={cn("flex items-start gap-2 rounded-lg border px-3 py-2 text-[13px] leading-5", noticeTones[tone], className)}
    >
      {icon && <span className="mt-0.5 shrink-0">{icon}</span>}
      <div className="min-w-0 flex-1 break-words">{children}</div>
    </div>
  );
}

/** Small print under a field. */
export function Fine({ tone = "quiet", id, children }: { tone?: "quiet" | "good" | "bad"; id?: string; children: ReactNode }) {
  return (
    <p
      id={id}
      className={cn(
        "text-[11px] leading-4",
        tone === "bad" ? "text-red-300" : tone === "good" ? "text-emerald-300" : "text-muted-foreground/80",
      )}
    >
      {children}
    </p>
  );
}

/** A label, its hint, and what goes under it. A control takes the id, so the
 * label names it. */
export function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: ReactNode;
  children: ReactNode | ((id: string) => ReactNode);
}) {
  const id = useId();
  const words = (
    <>
      {label}
      {hint && <span className="ml-1.5 font-normal text-muted-foreground/50">{hint}</span>}
    </>
  );
  const cls = "text-[12px] font-medium text-muted-foreground";
  return (
    <div className="grid min-w-0 content-start gap-1.5">
      {typeof children === "function" ? (
        <>
          <label htmlFor={id} className={cls}>{words}</label>
          {children(id)}
        </>
      ) : (
        <>
          <label className={cls}>{words}</label>
          {children}
        </>
      )}
    </div>
  );
}

export function TextField({
  label,
  hint,
  value,
  onChange,
  placeholder,
  secret,
  numeric,
  name,
  disabled,
  problem,
  children,
}: {
  label: string;
  hint?: ReactNode;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  secret?: boolean;
  numeric?: boolean;
  name?: string;
  disabled?: boolean;
  /** Why the value can't be right. Takes the place of the small print. */
  problem?: ReactNode;
  /** Small print. */
  children?: ReactNode;
}) {
  return (
    <Field label={label} hint={hint}>
      {(id) => (
        <>
          <input
            id={id}
            name={name}
            type={secret ? "password" : "text"}
            inputMode={numeric ? "numeric" : undefined}
            autoComplete={secret ? "new-password" : "off"}
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            value={value}
            onChange={(e) => onChange(e.target.value)}
            placeholder={placeholder}
            disabled={disabled}
            aria-invalid={problem ? true : undefined}
            aria-describedby={problem ? `${id}-problem` : undefined}
            className={cn(inputCls, problem && problemCls)}
          />
          {problem ? <Fine tone="bad" id={`${id}-problem`}>{problem}</Fine> : children}
        </>
      )}
    </Field>
  );
}

export function SelectField({
  label,
  hint,
  value,
  onChange,
  name,
  disabled,
  options,
  children,
}: {
  label: string;
  hint?: ReactNode;
  value: string;
  onChange: (value: string) => void;
  name?: string;
  disabled?: boolean;
  /** The <option>s. */
  options: ReactNode;
  /** Small print. */
  children?: ReactNode;
}) {
  return (
    <Field label={label} hint={hint}>
      {(id) => (
        <>
          <select id={id} name={name} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)} className={inputCls}>
            {options}
          </select>
          {children}
        </>
      )}
    </Field>
  );
}

/** A part of a card that opens: a guide, or what few people need. */
export function Fold({
  title,
  quiet,
  defaultOpen = false,
  children,
}: {
  title: ReactNode;
  quiet?: boolean;
  defaultOpen?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className="overflow-hidden rounded-xl border border-border/60 bg-card/30">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className={cn(
          "flex w-full items-center justify-between px-4 text-left transition-colors hover:bg-muted/30",
          quiet ? "py-2.5" : "py-3",
        )}
      >
        <span className={quiet ? "text-[12px] font-medium text-muted-foreground" : "text-[13px] font-medium text-foreground"}>
          {title}
        </span>
        <ChevronDown className={cn("size-4 shrink-0 text-muted-foreground transition-transform", open && "rotate-180")} />
      </button>
      {open && <div className="space-y-4 border-t border-border/50 px-4 py-4">{children}</div>}
    </div>
  );
}

/** A guide's numbered steps. */
export function Steps({ children }: { children: ReactNode }) {
  return <ol className="flex flex-col gap-3">{children}</ol>;
}

export function Step({ n, title, children }: { n: number; title?: string; children: ReactNode }) {
  return (
    <li className="flex gap-3">
      <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-primary/10 text-[11px] font-semibold text-primary ring-1 ring-primary/15">
        {n}
      </span>
      <div className="flex min-w-0 flex-col gap-0.5 pt-0.5">
        {title && <span className="text-[13px] font-medium leading-tight text-foreground">{title}</span>}
        <div className="text-[12px] leading-relaxed text-muted-foreground/80">{children}</div>
      </div>
    </li>
  );
}

export function Code({ children }: { children: ReactNode }) {
  return <code className="break-words rounded bg-muted/40 px-1 py-0.5 font-mono text-[11px]">{children}</code>;
}

/** A link in a sentence, to a page outside the app. */
export function OutLink({ href, className, children }: { href: string; className?: string; children: ReactNode }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className={cn("inline-flex w-fit items-center gap-0.5 text-primary underline underline-offset-2 transition-colors hover:text-primary/80", className)}
    >
      {children}
      <ExternalLink className="size-3 shrink-0" />
    </a>
  );
}
