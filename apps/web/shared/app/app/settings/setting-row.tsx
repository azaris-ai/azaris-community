"use client";

import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

/** One setting: what it is and what it does, with its control beside it, or
 * under it where the card is narrow. */
export function SettingRow({
  title,
  text,
  htmlFor,
  divided,
  children,
}: {
  title: string;
  text: ReactNode;
  /** Makes the title the control's label. */
  htmlFor?: string;
  /** A rule above, for every row but the first. */
  divided?: boolean;
  children?: ReactNode;
}) {
  const titleClass = "text-[14px] font-medium text-foreground";
  return (
    <div className={cn("@container", divided && "mt-4 border-t border-border pt-4")}>
      <div className="flex flex-col gap-3 @md:flex-row @md:items-center @md:justify-between @md:gap-4">
        <div className="min-w-0">
          {htmlFor ? (
            <label htmlFor={htmlFor} className={titleClass}>
              {title}
            </label>
          ) : (
            <p className={titleClass}>{title}</p>
          )}
          <div className="text-[13px] text-muted-foreground">{text}</div>
        </div>
        {children && <div className="shrink-0">{children}</div>}
      </div>
    </div>
  );
}

export function SettingSwitch({
  label,
  on,
  onToggle,
  disabled,
  describedBy,
}: {
  label: string;
  on: boolean;
  onToggle: () => void;
  disabled?: boolean;
  describedBy?: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-label={label}
      aria-describedby={describedBy}
      aria-checked={on}
      disabled={disabled}
      onClick={onToggle}
      className={cn(
        "relative h-6 w-11 shrink-0 rounded-full border transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary disabled:pointer-events-none disabled:opacity-40",
        on ? "border-primary/60 bg-primary" : "border-border bg-muted/60 hover:bg-muted",
      )}
    >
      <span
        className={cn(
          "absolute top-0.5 size-4.5 rounded-full bg-background shadow transition-[left]",
          on ? "left-[calc(100%-1.25rem)]" : "left-0.5",
        )}
      />
    </button>
  );
}

export function SettingSelect<Value extends string | number>({
  id,
  value,
  options,
  onChange,
}: {
  id: string;
  value: Value;
  options: readonly { value: Value; label: string }[];
  onChange: (value: Value) => void;
}) {
  return (
    <select
      id={id}
      value={value}
      onChange={(event) => {
        const picked = options.find((option) => String(option.value) === event.target.value);
        if (picked) onChange(picked.value);
      }}
      className="h-9 w-full rounded-lg border border-border bg-background px-3 text-[13px] text-foreground outline-none transition-colors focus:border-primary/60 @md:w-auto pointer-coarse:text-[16px]"
    >
      {options.map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  );
}
