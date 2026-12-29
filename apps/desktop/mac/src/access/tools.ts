// Names of the tools each owner switch turns on, and the apps that ask before
// every click. Kept apart from the executors so that settings and approvals
// don't load them.

/** Behind the "Read files" switch (all free). */
export const FILES_READ_TOOLS = ["local_files_list", "local_files_read", "local_files_search", "local_files_send_to_agent"] as const;
/** Behind the "Change files" switch (all ask). */
export const FILES_WRITE_TOOLS = [
  "local_files_write",
  "local_files_move",
  "local_files_trash",
  "local_files_mkdir",
  "local_files_save_from_agent",
] as const;

export const SCREEN_TOOLS = [
  "local_screen_screenshot",
  "local_screen_apps",
  "local_screen_scroll",
  "local_screen_click",
  "local_screen_type",
  "local_screen_key",
  "local_screen_open_app",
] as const;

export const MAC_APP_READ_TOOLS = [
  "local_mail_search",
  "local_mail_read",
  "local_calendar_list",
  "local_contacts_search",
  "local_notes_search",
  "local_notes_read",
  "local_reminders_list",
] as const;
export const MAC_APP_WRITE_TOOLS = ["local_mail_draft", "local_mail_send", "local_calendar_create", "local_reminders_create", "local_notes_create"] as const;
export type MacAppTool = (typeof MAC_APP_READ_TOOLS)[number] | (typeof MAC_APP_WRITE_TOOLS)[number];

export const MESSAGES_TOOLS = ["local_messages_list", "local_messages_read", "local_messages_search", "local_messages_send"] as const;
export type MessagesTool = (typeof MESSAGES_TOOLS)[number];

export const CODE_TOOLS = ["local_code_start", "local_code_status", "local_code_stop", "local_code_runs"] as const;
export type CodeTool = (typeof CODE_TOOLS)[number];

export const TERMINAL_TOOLS = ["local_terminal_run"] as const;
export type TerminalTool = (typeof TERMINAL_TOOLS)[number];

/** This app under every identity it is built with: agents never open or drive one. */
export const OUR_BUNDLES: ReadonlySet<string> = new Set(["ai.azaris.desktop", "ai.azaris.community"]);

export const NOTIFICATION_CENTER = "com.apple.notificationcenterui";

/**
 * Apps where one approval never stands for the next: terminals and script
 * runners (typing there is a shell), settings, password managers, and Mail
 * and Messages, where a keystroke can send as the owner (local_mail_send
 * never gets "always"; screen control mustn't be the way around it).
 */
export const ASK_EVERY_TIME_BUNDLES = new Set([
  "com.apple.mail",
  "com.apple.MobileSMS",
  "com.apple.Terminal",
  "com.googlecode.iterm2",
  "dev.warp.Warp-Stable",
  "com.mitchellh.ghostty",
  "org.alacritty",
  "net.kovidgoyal.kitty",
  "com.github.wez.wezterm",
  "co.zeit.hyper",
  "com.apple.ScriptEditor2",
  "com.apple.Automator",
  "com.apple.shortcuts",
  "com.apple.systempreferences",
  "com.apple.keychainaccess",
  "com.apple.Passwords",
  "com.1password.1password",
  "com.bitwarden.desktop",
  "com.apple.ActivityMonitor",
]);

/** Whether approving one action in this app never covers the next. */
export function asksEveryTime(bundle: string): boolean {
  return ASK_EVERY_TIME_BUNDLES.has(bundle);
}
