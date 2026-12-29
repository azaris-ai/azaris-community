"use client";

import { createContext, useContext, type ReactNode } from "react";

import { cn } from "@/lib/utils";

/** Set by a page that titles its sections itself (the tabs of a settings
 * page): the cards keep their box but drop the small uppercase header. */
export const SettingsSectionTitles = createContext(true);

/** The card everything in Settings sits in, under a small uppercase header. */
export function SettingsSection({
  id,
  title,
  children,
  tone = "default",
}: {
  /** A fragment target, so other pages can land on one card. */
  id?: string;
  title: string;
  children: ReactNode;
  tone?: "default" | "danger";
}) {
  const showTitle = useContext(SettingsSectionTitles);
  return (
    <section id={id} aria-label={showTitle ? undefined : title} className="scroll-mt-6">
      {showTitle && (
        <h2
          className={cn(
            "mb-4 text-[11px] font-medium uppercase tracking-[0.15em]",
            tone === "danger" ? "text-red-400/70" : "text-muted-foreground/70",
          )}
        >
          {title}
        </h2>
      )}
      <div
        className={cn(
          "rounded-xl border p-5",
          tone === "danger" ? "border-red-500/20 bg-red-500/[0.02]" : "border-border bg-card/40",
        )}
      >
        {children}
      </div>
    </section>
  );
}
