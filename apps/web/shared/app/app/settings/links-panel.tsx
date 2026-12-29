"use client";

import { ArrowUpRight } from "lucide-react";

import { cn } from "@/lib/utils";
import { SettingsSection } from "./section";

/** Pages to read, each in a new tab so reading one doesn't leave the app:
 * the privacy policy, the terms, support. */
export function LinksPanel({ title, links }: { title: string; links: readonly { label: string; href: string }[] }) {
  return (
    <SettingsSection title={title}>
      <ul>
        {links.map((link, i) => (
          <li key={link.href} className={cn(i > 0 && "border-t border-border")}>
            <a
              href={link.href}
              target="_blank"
              rel="noopener"
              className={cn(
                "flex items-center justify-between gap-4 text-[14px] font-medium text-foreground transition-colors hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60",
                // The card pads the outer edges; rows split the space between.
                i > 0 && "pt-3",
                i < links.length - 1 && "pb-3",
              )}
            >
              {link.label}
              <ArrowUpRight className="size-4 shrink-0 text-muted-foreground" aria-hidden />
            </a>
          </li>
        ))}
      </ul>
    </SettingsSection>
  );
}
