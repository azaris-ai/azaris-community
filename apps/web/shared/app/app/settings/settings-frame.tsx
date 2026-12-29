"use client";

import type { ReactNode } from "react";

import { OverlaysOnBody } from "@/app/_components/ui/overlay-host";
import { SettingsSectionTitles } from "./section";
import { SectionNav, SectionPanel, type SectionDef } from "./section-rail";

// A settings page: whose settings these are and what can be done about them
// in a header, then one section at a time behind a rail. Settings and Agent
// settings are both this. Which sections there are is the product's choice.

export interface SettingsPageSection<Id extends string> extends SectionDef<Id> {
  content: ReactNode;
  /** Mount it the first time it opens. Leave it out where the rail's summary
   * comes from the section itself. */
  lazy?: boolean;
}

export function SettingsFrame<Id extends string>({
  avatar,
  name,
  suffix,
  badge,
  status,
  actions,
  sections,
  section,
  onSection,
  prefix,
  label,
}: {
  avatar: ReactNode;
  name: string;
  /** Read out after the name: ", account settings". */
  suffix: string;
  badge?: string;
  status: ReactNode;
  actions?: ReactNode;
  sections: SettingsPageSection<Id>[];
  /** The open one (useSectionHash). */
  section: Id;
  onSection: (id: Id) => void;
  prefix: string;
  label: string;
}) {
  return (
    <OverlaysOnBody.Provider value>
      <div className="@container h-full overflow-y-auto bg-background">
        <div className="mx-auto max-w-5xl px-4 pb-16 pt-6 @xl:px-6 @3xl:px-8 @3xl:pt-8">
          <header className="flex flex-col gap-4 @xl:flex-row @xl:items-center @xl:justify-between">
            <div className="flex min-w-0 items-center gap-4">
              {avatar}
              <div className="min-w-0">
                <div className="flex min-w-0 items-center gap-2">
                  <h1 className="truncate text-[22px] font-semibold tracking-tight text-foreground">
                    {name}
                    <span className="sr-only">{suffix}</span>
                  </h1>
                  {badge && (
                    <span className="shrink-0 rounded-full border border-border bg-muted/40 px-2 py-0.5 text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
                      {badge}
                    </span>
                  )}
                </div>
                <div className="mt-1 flex min-w-0 items-center gap-1.5 text-[13px] text-muted-foreground">{status}</div>
              </div>
            </div>
            {actions}
          </header>

          <div className="mt-6 @3xl:mt-10 @3xl:grid @3xl:grid-cols-[13rem_minmax(0,1fr)] @3xl:gap-10">
            <SectionNav sections={sections} current={section} onSelect={onSection} prefix={prefix} label={label} />
            <SettingsSectionTitles.Provider value={false}>
              <div className="mt-6 min-w-0 @3xl:mt-0">
                {sections.map((s) => (
                  <SectionPanel key={s.id} id={s.id} section={section} sections={sections} prefix={prefix} lazy={s.lazy}>
                    {s.content}
                  </SectionPanel>
                ))}
              </div>
            </SettingsSectionTitles.Provider>
          </div>
        </div>
      </div>
    </OverlaysOnBody.Provider>
  );
}
