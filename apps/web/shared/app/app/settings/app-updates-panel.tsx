"use client";

import { Moon } from "lucide-react";

import { cn } from "@/lib/utils";

import { SettingsSection } from "./section";
import { SettingRow, SettingSwitch } from "./setting-row";

/** Which version of the desktop app this is, and the switch between regular
 * and nightly updates. The app asks before it turns nightly on. */
export function AppUpdatesPanel({
  version,
  nightly,
  busy,
  onToggle,
}: {
  version: string;
  nightly: boolean;
  busy?: boolean;
  onToggle: () => void;
}) {
  return (
    <SettingsSection title="App updates">
      <SettingRow
        title={`Azaris ${version}`}
        text={nightly ? "This app gets nightly updates." : "This app gets regular updates."}
      >
        <span
          className={cn(
            "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[12px] font-semibold",
            nightly ? "border-[#2b3a63] bg-[#0b1020] text-[#9fd2ff]" : "border-border bg-muted/60 text-muted-foreground",
          )}
        >
          {nightly && <Moon className="size-3" aria-hidden />}
          {nightly ? "Nightly" : "Regular"}
        </span>
      </SettingRow>
      <SettingRow
        divided
        title="Nightly updates"
        text={
          <>
            <p>Get each change soon after it is made, before many people have tried it. Some may break things.</p>
            <p className="mt-2">
              {nightly
                ? "If you turn this off, you keep this version until a regular update is newer."
                : "The Dock icon turns dark while this is on, so you can tell which one you have."}
            </p>
          </>
        }
      >
        <SettingSwitch label="Nightly updates" on={nightly} disabled={busy} onToggle={onToggle} />
      </SettingRow>
    </SettingsSection>
  );
}
