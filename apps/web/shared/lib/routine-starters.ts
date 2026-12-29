// One-tap starters for an agent with no routines yet (the Routines page's
// empty state). Each is a concrete job the agent can repeat with the owner
// in the loop, never a whole role ("run my social media"). They are picked
// from the agent's description by keyword, so a support agent is offered the
// support inbox; a tap sends the text to the agent to draft, like typing it
// would.

const FIRST = "Brief me every weekday at 8am";

const MATCHED: { keywords: string[]; text: string }[] = [
  {
    keywords: ["inbox", "email", "e-mail", "mail", "gmail"],
    text: "Check my inbox twice a day and draft replies for me to approve",
  },
  {
    keywords: ["calendar", "meeting", "schedule", "appointment"],
    text: "Every evening, tell me what's on my calendar tomorrow",
  },
  {
    keywords: ["sales", "stripe", "revenue", "orders", "shop", "store"],
    text: "Text me yesterday's sales every morning at 8",
  },
  {
    keywords: ["lead", "leads", "crm", "hubspot", "prospect"],
    text: "Tell me when a new lead comes in",
  },
  {
    keywords: ["support", "ticket", "customer"],
    text: "Check the support inbox every 30 minutes and flag anything urgent",
  },
  {
    keywords: ["newsletter", "blog", "content", "instagram", "social", "post"],
    text: "Draft my weekly newsletter every Friday for me to review",
  },
  {
    keywords: ["invoice", "invoices", "billing", "accounting", "quickbooks"],
    text: "Remind me about overdue invoices every Monday morning",
  },
  {
    keywords: ["competitor", "pricing", "price", "website", "monitor", "watch"],
    text: "Tell me when a competitor's pricing page changes",
  },
];

const DEFAULTS = [
  "Check my inbox twice a day and draft replies for me to approve",
  "Every evening, tell me what's on my calendar tomorrow",
  "Every Friday afternoon, send me a summary of my week",
];

const MAX = 4;

/** Up to four starters for an agent with this description. */
export function routineStarters(description?: string | null): string[] {
  const words = new Set((description ?? "").toLowerCase().match(/[a-z]+(?:-[a-z]+)*/g) ?? []);
  const out = [FIRST];
  for (const group of MATCHED) {
    if (out.length >= MAX) break;
    if (group.keywords.some((k) => words.has(k)) && !out.includes(group.text)) out.push(group.text);
  }
  for (const text of DEFAULTS) {
    if (out.length >= MAX) break;
    if (!out.includes(text)) out.push(text);
  }
  return out;
}
