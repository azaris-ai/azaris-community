// When a connector grid shows its search box. Ways to talk has a handful of
// messaging apps, and a search box over those is clutter, so a channel grid gets
// one only once it holds more than this many. Integrations always has one.
export const CHANNEL_SEARCH_MINIMUM = 12;

export type TileKinds = "all" | "channels" | "integrations";

export function showsTileSearch(kinds: TileKinds, tileCount: number): boolean {
  return kinds !== "channels" || tileCount > CHANNEL_SEARCH_MINIMUM;
}

// The search box matches a tile's visible name plus hidden keywords and its
// category, the way people type: every word has to appear somewhere in them, in
// any order. "google calendar" finds Google Workspace through "google" and
// "calendar".
export function matchesQuery(query: string, ...texts: string[]): boolean {
  const haystack = texts.join(" ").toLowerCase();
  return query
    .toLowerCase()
    .split(/\s+/)
    .every((word) => haystack.includes(word));
}

// Google Workspace's hidden search words: the Google products its connection
// reaches and the short forms people type. Words are matched inside other words,
// so a long one can swallow a short search ("spreadsheets" would make "google
// ads" find this tile).
export const GOOGLE_WORKSPACE_KEYWORDS =
  "google gsuite g suite gmail email calendar gcal drive gdrive docs gdocs sheets gsheets slides forms meet tasks contacts";

// The Google products people look for by name. Each gets a tile of its own.
export const GOOGLE_APP_TILES: readonly { id: string; name: string; keywords: string }[] = [
  { id: "gmail", name: "Gmail", keywords: "gmail google mail email inbox" },
  { id: "google_calendar", name: "Google Calendar", keywords: "google calendar gcal events schedule" },
  { id: "google_drive", name: "Google Drive", keywords: "google drive gdrive files folders" },
  { id: "google_docs", name: "Google Docs", keywords: "google docs gdocs documents" },
  { id: "google_sheets", name: "Google Sheets", keywords: "google sheets gsheets" },
];

/** The Google Workspace tile or one of the Google product tiles that open it. */
export function opensGoogleWorkspace(id: string): boolean {
  return id === "google_workspace" || GOOGLE_APP_TILES.some((t) => t.id === id);
}
