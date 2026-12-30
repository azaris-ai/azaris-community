// A running sentence for a tool call, in the customer's terms: not
// "GOOGLESUPER_FETCH_EMAILS running" but "Checking your email". Built from
// the tool's name (mcp prefix stripped) and, when Hermes sends one, its
// label. Falls back to something true and vague rather than nothing.

import type { ToolCall } from "@/lib/chat-types";
import { toolApp } from "@/lib/tool-apps";
import { mcpServerOf } from "@/lib/tool-icons";

function strip(tool: string): string {
  return (tool || "").replace(/^mcp__[a-z0-9_.-]+__/i, "");
}

// Ordered: the first match wins, so the specific (calendar) precedes the
// broad (google workspace).
const PHRASES: Array<[RegExp, string]> = [
  [/^clarify$|ask_?user|ask_?question/i, "Asking you a question"],
  // Azaris's own tools and Hermes's helpers, ahead of the broad patterns:
  // "tool_call" (a deferred tool, name unknown here) isn't a phone call,
  // and session_search isn't a web search.
  [/^tool_call$/, "Working on it"],
  [/^CHECK_INTEGRATION$/, "Checking your connected apps"],
  [/^LIST_AGENTS$/, "Checking your team"],
  [/^MESSAGE_AGENT$/, "Asking a teammate"],
  [/^CREATE_AGENT$/, "Setting up a new agent"],
  [/^SET_MY_DESCRIPTION$/, "Saving what I do for you"],
  [/^OPEN_PANEL$/, "Opening that for you"],
  [/^GET_[A-Z_]*USAGE$/, "Checking your usage"],
  [/^REVIEW_/, "Preparing a draft for you to review"],
  [/^todo(_list)?$/, "Planning the steps"],
  [/^delegate_task$/, "Handing part of this to a helper"],
  [/^session_search$/, "Looking through past conversations"],
  [/^send_message$/, "Sending a message"],
  [/^text_to_speech$/, "Recording a voice note"],
  // Fleet tools, ahead of the broad calendar pattern: a safety or idle
  // "event" is a truck's, not a meeting.
  [/^MOTIVE_SEND_MESSAGE$/i, "Messaging your drivers"],
  [/^MOTIVE_/i, "Checking your fleet in Motive"],
  [/^SAMSARA_/i, "Checking your fleet in Samsara"],
  [/^FULLBAY_/i, "Checking your shop in Fullbay"],
  [/^RFMS_(ADD_NOTES|UPDATE_ORDER|EXPORT_QUOTE|SET_JOB_STATUS|SET_JOB_NOTES|CREATE_REMARK|RECORD_PAYMENT|ADD_ATTACHMENT)$/i, "Updating RFMS"],
  [/^RFMS_/i, "Checking RFMS"],
  // Fiken ahead of the broad email pattern: fiken_inbox and
  // fiken_upload_to_inbox are Fiken's document inbox, not email.
  [/^FIKEN_UPLOAD_TO_INBOX$/i, "Filing a document in Fiken"],
  [/^FIKEN_(CREATE_PURCHASE_DRAFT|ATTACH_TO_PURCHASE_DRAFT)$/i, "Preparing a draft in Fiken"],
  [/^FIKEN_/i, "Checking your Fiken books"],
  // Apple Calendar's writes say what they do, ahead of the broad calendar
  // pattern.
  [/^APPLE_CALENDAR_CREATE_EVENT$/i, "Adding it to your calendar"],
  [/^APPLE_CALENDAR_UPDATE_EVENT$/i, "Updating your calendar"],
  [/^APPLE_CALENDAR_DELETE_EVENT$/i, "Removing it from your calendar"],
  [/^APPLE_CALENDAR_FREE_BUSY$/i, "Finding free time"],
  [/^GMAIL_(SEND|REPLY|FORWARD)_/i, "Sending an email"],
  [/^GMAIL_(CREATE_EMAIL|UPDATE)_DRAFT$/i, "Writing an email draft"],
  [/^GMAIL_(CREATE_LABEL|BATCH_MODIFY_MESSAGES|MOVE_TO_TRASH)$/i, "Sorting your email"],
  [/^GMAIL_SEARCH_PEOPLE$/i, "Looking up a contact"],
  [/^GMAIL_/i, "Checking your email"],
  [/calendar|event|GOOGLECALENDAR/i, "Checking your calendar"],
  [/GMAIL|mail|email|inbox|message_?thread/i, "Checking your email"],
  [/GOOGLEDRIVE|drive|GOOGLEDOCS|docs?_|sheets?_|GOOGLESHEETS/i, "Looking through your Google files"],
  [/^GOOGLESUPER_/i, "Working in Google Workspace"],
  [/^INSTAGRAM_|^FACEBOOK_|^META_/i, "Checking your social inbox"],
  [/^SLACK_/i, "Working in Slack"],
  [/^NOTION_/i, "Working in Notion"],
  [/^HUBSPOT_/i, "Working in HubSpot"],
  [/^SHOPIFY_/i, "Checking your store"],
  [/^ASI_/i, "Looking up ESP products"],
  [/^N8N_/i, "Working in n8n"],
  [/^KITCHEN_/i, "Checking your client portal"],
  [/^THRIVECART_/i, "Checking your ThriveCart sales"],
  [/^KARTRA_/i, "Working in Kartra"],
  [/^TOAST_SCHEDULED_SHIFTS$/i, "Checking your Toast schedule"],
  [/^TOAST_/i, "Checking your Toast sales"],
  [/^VELOCE_/i, "Checking your Veloce sales"],
  [/^WOOCOMMERCE_/i, "Checking your WooCommerce store"],
  [/^WALMART_/i, "Checking your Walmart sales"],
  [/^EBAY_/i, "Checking your eBay sales"],
  [/^SPOTIFY_(PLAY|PLAYER_CONTROL|ADD_TO_QUEUE)$/i, "Using Spotify"],
  [/^SPOTIFY_(CREATE|UPDATE|ADD_TO|REMOVE_FROM|REORDER)_PLAYLIST$/i, "Working on your Spotify playlists"],
  [/^SPOTIFY_(SAVE_TO|REMOVE_FROM)_LIBRARY$/i, "Working on your Spotify library"],
  [/^SPOTIFY_/i, "Checking Spotify"],
  [/^KALSHI_PLACE_ORDER$/i, "Placing your Kalshi order"],
  [/^KALSHI_CANCEL_ORDER$/i, "Cancelling your Kalshi order"],
  [/^KALSHI_(BALANCE|POSITIONS|ORDERS|FILLS|SETTLEMENTS)$/i, "Checking your Kalshi account"],
  [/^KALSHI_/i, "Checking the markets on Kalshi"],
  [/^TIDYCAL_CREATE_BOOKING$/i, "Booking it in TidyCal"],
  [/^TIDYCAL_CANCEL_BOOKING$/i, "Cancelling the booking"],
  [/^TIDYCAL_RESCHEDULE_BOOKING$/i, "Moving the booking"],
  [/^TIDYCAL_ADD_BOOKING_GUEST$/i, "Inviting the guest"],
  [/^TIDYCAL_(ACCOUNT|LIST_|GET_|AVAILABLE_TIMES|API_REQUEST)/i, "Checking your TidyCal"],
  [/^TIDYCAL_/i, "Updating TidyCal"],
  [/^LETSBOOK_CREATE_BOOKING$/i, "Booking it in Let's Book"],
  [/^LETSBOOK_CANCEL_BOOKING$/i, "Cancelling the booking"],
  [/^LETSBOOK_CONFIRM_BOOKING$/i, "Confirming the booking"],
  [/^LETSBOOK_UPDATE_BOOKING$/i, "Changing the booking"],
  [/^LETSBOOK_(ACCOUNT|LIST_|GET_|FIND_|AVAILABILITY|API_REQUEST)/i, "Checking Let's Book"],
  [/^LETSBOOK_/i, "Updating Let's Book"],
  [/^PIKZELS_(GENERATE|RECREATE|EDIT)_THUMBNAIL$/i, "Working on your thumbnail"],
  [/^PIKZELS_SCORE_THUMBNAIL$/i, "Checking your thumbnail's score"],
  [/^PIKZELS_GENERATE_TITLES$/i, "Writing title ideas"],
  [/^PIKZELS_/i, "Working in Pikzels"],
  [/^CRAYO_AUTOCLIP$/i, "Working on your clips"],
  [/^CRAYO_(GET_AUTOCLIP|LIST_AUTOCLIPS)$/i, "Checking your clips"],
  [/^CRAYO_EXPORT_PROJECT$/i, "Working on your video"],
  [/^CRAYO_(GET_EXPORT|LIST_EXPORTS)$/i, "Checking your video"],
  [/^CRAYO_(UPLOAD_FILE|IMPORT_ASSET)$/i, "Sending your file to Crayo"],
  [/^CRAYO_DOWNLOAD$/i, "Saving your file from Crayo"],
  [/^CRAYO_VOICEOVER$/i, "Recording a voiceover"],
  [/^CRAYO_IMAGE$/i, "Working on an image"],
  [/^CRAYO_/i, "Working in Crayo"],
  [/^DEPUTY_(CREATE_SHIFT|APPROVE_TIMESHEETS)$/i, "Updating your Deputy roster"],
  [/^DEPUTY_/i, "Checking your Deputy roster"],
  [/^GetLiveContext$/, "Checking your home"],
  [/^Hass[A-Z]/, "Controlling your home"],
  [/^STRIPE_|^QUICKBOOKS_/i, "Checking your finances"],
  [/^SQUARE_|^AZARIS_SQUARE_/i, "Checking your Square sales"],
  [/^GITHUB_|^LINEAR_|^ASANA_/i, "Checking your projects"],
  [/^ZOOM_|^CALENDLY_/i, "Checking your meetings"],
  [/^WIX_MCP_/i, "Working on your site"],
  [/browser|browse|navigate|click|screenshot/i, "Using the browser"],
  [/web[_.]?search|web[_.]?tools|tavily|keenable/i, "Searching the web"],
  [/fetch|http|url|scrape|read_?page/i, "Reading a web page"],
  [/terminal|shell|bash|exec|command|process/i, "Running a command"],
  [/write[_.]?file|edit|create[_.]?file|patch/i, "Writing a file"],
  [/read[_.]?file|file|fs[_.]|glob|grep|list_?dir/i, "Reading files"],
  [/memory|honcho|recall|remember/i, "Going through memory"],
  [/image|photo|vision|render|generate/i, "Working on an image"],
  [/cron|schedule|remind/i, "Setting up a schedule"],
  [/phone|call/i, "Placing a call"],
  [/search|query|lookup|find/i, "Looking something up"],
];

// Remote MCP servers' tool names don't say whose they are, and read wrong on
// their own: Metricool's schedule_post would be "Setting up a schedule".
const SERVER_PHRASES: Record<string, string> = {
  metricool: "Working in Metricool",
  sandcastles: "Working in Sandcastles",
  tradingview: "Working in TradingView",
  flodesk: "Working in Flodesk",
  replit: "Working in Replit",
  lovable: "Working in Lovable",
  whop_mcp: "Working in Whop",
  structured: "Working in Structured",
  ubersuggest: "Working in Ubersuggest",
  twenty_mcp: "Working in Twenty",
  // Insightly's search, tasks and projects are its CRM, not a web lookup or
  // the machine's files.
  insightly: "Working in Insightly",
  // RingCentral's search, contacts and texts are its phone system, not a web
  // lookup or the owner's own messages.
  ringcentral: "Working in RingCentral",
  zoom_phone: "Working in Zoom Phone",
  outscraper: "Working in Outscraper",
  commas: "Working in Commas",
  sprout_social: "Working in Sprout Social",
  blotato: "Working in Blotato",
  buffer: "Working in Buffer",
  netlify: "Working in Netlify",
  composio_connect: "Working in Composio",
  // execute_zapier_write_action would read as "Running a command".
  zapier: "Working in Zapier",
  songstats: "Working in Songstats",
  // list_files and get_file would read as "Reading files".
  plaud: "Checking your Plaud recordings",
  fieldy: "Checking your Fieldy conversations",
  // message_schedule_* would read as "Setting up a schedule".
  eztexting: "Working in EZ Texting",
  // list_form_responses and the email tools would read as reading a list or email.
  jotform_form_backend: "Working in Jotform",
  // browse and manage_files would read as "Using the browser" and "Reading files".
  shade: "Working in Shade",
  // getPageSemantic, createPage and the table tools would read as reading
  // a web page or a file.
  weweb: "Working in WeWeb",
  // get_file, get_document and create_entry would read as reading or
  // writing a file.
  cognitoforms: "Working in Cognito Forms",
  creativeos: "Working in CreativeOS",
  // edit_clip and schedule_publish would read as "Writing a file" and
  // "Setting up a schedule".
  opusclip: "Working in OpusClip",
  // Its tool names are only seen on a live connect, and an edit or a rule
  // would read as "Writing a file" or "Setting up a schedule".
  monarch: "Working in Monarch",
  // files, search and tasks would read as "Reading files", "Looking
  // something up" and the like.
  assembly: "Working in Assembly",
  // editing_*, search_riverside and social_upload_create would read as
  // "Writing a file", "Looking something up" and the like.
  riverside: "Working in Riverside",
  // list_calls and get_call_ai_analysis would read as "Placing a call", which
  // reading the call log isn't.
  justcall: "Working in JustCall",
  // send_invoice and list_transactions would read as "Sending an email"
  // and the like.
  paypal: "Working in PayPal",
  // send_dm and create_post would read as "Sending a message" and the like,
  // and a community post isn't a social one.
  kajabi: "Working in Kajabi",
  // Its tools are its CLI's commands (campaigns_create, query, delete),
  // which would read as an email campaign, a search or a file deleted.
  superwall: "Working in Superwall",
  // render-paywall-screenshot, edit-paywall-ai and list-customer-events
  // would read as "Using the browser", "Writing a file" and "Checking your
  // calendar".
  revenuecat: "Working in RevenueCat",
  // get-my-watchlists, execute-write and place-trade would read as nothing,
  // a file written or nothing at all.
  etoro: "Working in eToro",
  cloudways: "Working in Cloudways",
  // createEnvelope, sendReminder and getEnvelopes would read as a file
  // written, a message sent or nothing at all.
  docusign: "Working in DocuSign",
  // Read only: oura_get and oura_sleep would read as a fetch or nothing at
  // all.
  oura: "Checking Oura",
  whoop: "Checking WHOOP",
};

/** The present-progressive line for a tool call. */
export function toolStatusPhrase(tool: string, label?: string): string {
  const byServer = SERVER_PHRASES[mcpServerOf(tool)];
  if (byServer) return byServer;
  const t = strip(tool);
  const app = toolApp(tool);
  for (const [re, phrase] of PHRASES) {
    // "TRELLO_SEARCH" is work in Trello, not a web search.
    if (app && !re.source.startsWith("^")) continue;
    if (re.test(t)) return phrase;
  }
  if (app) return `Working in ${app.name}`;
  const l = (label ?? "").trim();
  if (l) return l.charAt(0).toUpperCase() + l.slice(1);
  return "Working on it";
}

/** The phrase for whatever is running right now, else null. */
export function runningPhrase(calls: ToolCall[] | undefined): string | null {
  const running = (calls ?? []).filter((c) => c.status === "running");
  if (running.length === 0) return null;
  const last = running[running.length - 1];
  return toolStatusPhrase(last.tool, last.label);
}

// The same line once the batch is over: "Using the browser" reads as still
// busy under a check mark, "Used the browser" reads as a receipt.
const PAST_TENSE: [RegExp, string][] = [
  [/^Using /, "Used "],
  [/^Asking /, "Asked "],
  [/^Checking /, "Checked "],
  [/^Looking through /, "Looked through "],
  [/^Looking up /, "Looked up "],
  [/^Looking /, "Looked "],
  [/^Working in /, "Worked in "],
  [/^Working on an /, "Worked on an "],
  [/^Working on your /, "Worked on your "],
  [/^Searching /, "Searched "],
  [/^Reading /, "Read "],
  [/^Running /, "Ran "],
  [/^Writing /, "Wrote "],
  [/^Sorting /, "Sorted "],
  [/^Going through /, "Went through "],
  [/^Setting up /, "Set up "],
  [/^Placing /, "Placed "],
  [/^Saving /, "Saved "],
  [/^Preparing /, "Prepared "],
  [/^Planning /, "Planned "],
  [/^Handing /, "Handed "],
  [/^Sending /, "Sent "],
  [/^Recording /, "Recorded "],
  [/^Opening /, "Opened "],
];

/** The receipt line for a finished batch: the last call's phrase in the past
 * tense, or "Used tools" when the phrase has no past form. */
export function donePhrase(calls: ToolCall[] | undefined): string {
  const list = calls ?? [];
  const last = list[list.length - 1];
  if (!last) return "Used tools";
  const phrase = toolStatusPhrase(last.tool, last.label);
  for (const [re, past] of PAST_TENSE) {
    if (re.test(phrase)) return phrase.replace(re, past);
  }
  return list.length === 1 ? "Used a tool" : "Used tools";
}

// A call's detail line on the rail: its label, unless the label is the code
// or command the agent ran ("python3 - <<'EOF' import json…"), which tells
// the owner nothing and reads as machinery. The row still says what it was.
// Hermes also falls back to the bare tool name when it has no preview
// (honcho_profile), which would put the slug back beside the readable name.
const CODE_TOOLS = /^(terminal|execute_code|process|shell|bash)$/i;

export function shownLabel(tool: string, label?: string): string | undefined {
  const l = (label ?? "").trim();
  if (!l || CODE_TOOLS.test(strip(tool)) || l === tool || l === strip(tool)) return undefined;
  return l;
}

// The agent looking up its own instructions — which tools exist, what a
// tool's schema is, what a skill says — is plumbing, not work the customer
// asked for. The trace leaves it out (the thinking already says "I'm
// checking the label-edit tool" in human words).
const PLUMBING_TOOLS = new Set(["tool_search", "tool_describe", "tool_list", "skill_view", "skills_list"]);

export function isPlumbingTool(tool: string): boolean {
  return PLUMBING_TOOLS.has(strip(tool).toLowerCase());
}
