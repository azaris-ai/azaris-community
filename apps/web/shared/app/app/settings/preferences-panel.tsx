"use client";

import { Fragment, type ReactNode } from "react";

import { SettingsSection } from "./section";
import { SettingRow, SettingSelect, SettingSwitch } from "./setting-row";

// Settings → Preferences: what this browser remembers for whoever sits at
// it. None of it reaches the account, so a phone and a laptop can differ. A
// setting the product doesn't have is left out by leaving out its prop.

export interface PreferenceToggle {
  on: boolean;
  onChange: (on: boolean) => void;
}

export type SidebarLayoutId = "tree" | "rail" | "columns";

/** The sidebar layouts, in the order Settings lists them. */
const SIDEBAR_LAYOUTS: { value: SidebarLayoutId; label: string; text: string }[] = [
  { value: "tree", label: "List", text: "Each agent's chats open under it in the list." },
  {
    value: "rail",
    label: "Agent faces",
    text: "Every agent as a face, with its name under it, beside the open agent's chats.",
  },
  {
    value: "columns",
    label: "Two columns",
    text: "Your agents in a list beside the open agent's chats, both always in view. The widest of the three.",
  },
];

export function PreferencesPanel<Wait extends string | number>({
  notifications,
  suggestedReplies,
  speakWait,
  thinkingSound,
  agentColors,
  tidyDictation,
  sidebarLayout,
}: {
  /** `blocked`: the browser refuses them until the owner allows the site.
   * `note` says what it takes to get them here. */
  notifications?: PreferenceToggle & { blocked?: boolean; note: string };
  suggestedReplies?: PreferenceToggle;
  speakWait?: { value: Wait; options: readonly { value: Wait; label: string }[]; onChange: (value: Wait) => void };
  thinkingSound?: PreferenceToggle;
  agentColors?: PreferenceToggle;
  tidyDictation?: PreferenceToggle;
  sidebarLayout: { value: SidebarLayoutId; onChange: (value: SidebarLayoutId) => void };
}) {
  const rows: ((divided: boolean) => ReactNode)[] = [];
  const toggle = (title: string, text: string, setting?: PreferenceToggle) => {
    if (!setting) return;
    rows.push((divided) => (
      <SettingRow title={title} text={text} divided={divided}>
        <SettingSwitch label={title} on={setting.on} onToggle={() => setting.onChange(!setting.on)} />
      </SettingRow>
    ));
  };

  toggle(
    "Notifications",
    notifications?.blocked
      ? "Your browser is blocking notifications from Azaris. Allow them in the site settings (the icon left of the address), then reload."
      : `When an agent replies in a chat you're not looking at, posts an update, or is waiting on your answer. ${notifications?.note ?? ""}`.trim(),
    notifications,
  );
  toggle(
    "Suggested replies",
    "After each reply, a few things you might say next appear above the message box. Tap one to send it.",
    suggestedReplies,
  );
  if (speakWait) {
    rows.push((divided) => (
      <SettingRow
        title="Wait before replying"
        text="Give yourself more time to pause in Speak, or finish each turn with a button. Applies the next time you start Speak."
        htmlFor="speak-wait"
        divided={divided}
      >
        <SettingSelect id="speak-wait" {...speakWait} />
      </SettingRow>
    ));
  }
  toggle(
    "Thinking sound",
    "Soft blips in Speak while your agent works on a reply, so a pause never sounds like a dropped line.",
    thinkingSound,
  );
  toggle(
    "Agent colours in Speak",
    "Speak takes each agent's avatar colour instead of its usual blue, so you can tell at a glance who you're talking to.",
    agentColors,
  );
  toggle(
    "Tidy up dictation",
    "When you stop the mic in chat, a quick AI pass fixes punctuation, removes filler words and corrects misheard words, keeping what you said. Names from your agent's Words to listen for are spelled as listed.",
    tidyDictation,
  );
  rows.push((divided) => (
    <SettingRow
      title="Sidebar layout"
      text={`How your agents and their chats sit on larger screens. ${SIDEBAR_LAYOUTS.find((o) => o.value === sidebarLayout.value)?.text ?? ""}`}
      htmlFor="sidebar-layout"
      divided={divided}
    >
      <SettingSelect id="sidebar-layout" options={SIDEBAR_LAYOUTS} {...sidebarLayout} />
    </SettingRow>
  ));

  return (
    <SettingsSection title="Preferences">
      {rows.map((row, i) => (
        <Fragment key={i}>{row(i > 0)}</Fragment>
      ))}
    </SettingsSection>
  );
}
