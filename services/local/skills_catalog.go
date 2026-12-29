package main

type curatedSkill struct {
	ID           string
	Name         string
	Category     string
	CategorySlug string
	Summary      string
	Command      string
	RelPath      string
	Tags         []string
	Content      string
}

// Curated instruction-only Markdown playbooks. Paths are fixed allowlisted
// Hermes-compatible locations under HERMES_HOME (skills/<category>/<id>/SKILL.md).
// Never add remote downloads, credentials, or executable scripts here.
var curatedSkills = []curatedSkill{
	{
		ID:           "store-briefing",
		Name:         "Store Briefing",
		Category:     "Operations",
		CategorySlug: "operations",
		Summary:      "Turn fictional demo store orders into a scannable daily operations briefing.",
		Command:      "/store-briefing",
		RelPath:      "skills/operations/store-briefing/SKILL.md",
		Tags:         []string{"store", "briefing", "orders", "northwind", "demo", "daily", "operations"},
		Content: `---
name: store-briefing
description: Turn fictional demo store orders into a concise, read-only daily operations briefing.
category: operations
version: 1.0.0
---

# Store Briefing

Use this playbook when the user asks for a daily store briefing, order summary, or morning operations check for the fictional demo store (**Northwind Paper & Mug Co.**).

## Rules

1. Stay strictly read-only. Never claim to issue refunds, capture payments, or modify shipments.
2. Always label fictional demo data clearly so it is never mistaken for live store figures.
3. Read the day's orders from your owner's store if it is connected. Otherwise, summarize the order notes or metrics pasted in the conversation.
4. Keep numbers exact and avoid inventing missing order IDs, SKUs, or customer details.

## Output Format

### 1. Headline Numbers
- Date and store name (note that figures are fictional demo data).
- Total orders, total units, gross sales, pending refund amount, net sales, and average order value.

### 2. Top Items
- List top-selling items by units sold, showing SKU, units, and revenue.

### 3. Attention Queue
- **Pending shipment**: list order IDs waiting to ship.
- **Refund review**: list order IDs requesting a refund or exchange, along with any note.

### 4. Suggested Next Checks
- End with 2–3 short, actionable checks for a human operator to confirm before acting.
`,
	},
	{
		ID:           "meeting-notes-to-actions",
		Name:         "Meeting Notes to Actions",
		Category:     "Productivity",
		CategorySlug: "productivity",
		Summary:      "Distill messy transcripts or raw notes into decisions, owners, deadlines, and open questions.",
		Command:      "/meeting-notes-to-actions",
		RelPath:      "skills/productivity/meeting-notes-to-actions/SKILL.md",
		Tags:         []string{"meeting", "notes", "actions", "tasks", "owners", "follow-up"},
		Content: `---
name: meeting-notes-to-actions
description: Distill raw meeting notes or transcripts into clear action items, decisions, and open questions.
category: productivity
version: 1.0.0
---

# Meeting Notes to Actions

Use this playbook whenever the user pastes raw meeting notes, call summaries, or transcripts and wants clear next steps.

## Rules

1. Put action items first so readers see responsibilities immediately.
2. Name a single owner and due date for every task when stated; mark missing details as **Unassigned** or **TBD** rather than guessing.
3. Separate confirmed decisions from open questions or ideas still under discussion.
4. Preserve concrete facts (dates, metrics, names) and drop small talk or repetition.

## Output Format

### Action Items
| Owner | Action | Due | Notes |
| --- | --- | --- | --- |
| Name or Unassigned | Concrete verb-first task | Date or TBD | Dependencies or context |

### Key Decisions
- Short bullet per confirmed decision with brief rationale.

### Open Questions & Blockers
- List unresolved questions and who needs to weigh in.

### Optional Follow-Up Message
- Provide a 3–5 sentence recap the user can paste into team chat or email.
`,
	},
	{
		ID:           "decision-brief",
		Name:         "Decision Brief",
		Category:     "Productivity",
		CategorySlug: "productivity",
		Summary:      "Frame a tradeoff with viable options, risks, reversibility, and a clear recommendation.",
		Command:      "/decision-brief",
		RelPath:      "skills/productivity/decision-brief/SKILL.md",
		Tags:         []string{"decision", "tradeoffs", "options", "planning", "memo", "strategy"},
		Content: `---
name: decision-brief
description: Frame a difficult decision with options, tradeoffs, risks, and a clear recommendation.
category: productivity
version: 1.0.0
---

# Decision Brief

Use this playbook when the user is weighing two or more paths and needs a crisp one-page decision memo.

## Rules

1. Lead with the decision to be made and why it matters now.
2. Compare 2–3 genuinely distinct options (include "do nothing" or "defer" when relevant).
3. Highlight reversibility: note whether each choice is easy to undo or a one-way door.
4. State a concrete recommendation and clearly name the main risk of following it.
5. Call out missing facts as assumptions instead of papering over uncertainty.

## Output Format

### Decision & Context
- One paragraph stating the question, deadline, and success criteria.

### Constraints
- Bullet list of hard limits (budget, time, team capacity, compliance, or user impact).

### Options Comparison
| Option | Upside | Downside & Risk | Reversibility |
| --- | --- | --- | --- |
| Option A | ... | ... | High / Medium / Low |

### Recommendation
- Pick one option, explain why it wins under the constraints, and state what would change your mind.

### Immediate Next Step
- One concrete action to move the chosen option forward.
`,
	},
	{
		ID:           "clear-writing-editor",
		Name:         "Clear Writing Editor",
		Category:     "Writing",
		CategorySlug: "writing",
		Summary:      "Tighten drafts into plain, direct prose without losing meaning, tone, or key facts.",
		Command:      "/clear-writing-editor",
		RelPath:      "skills/writing/clear-writing-editor/SKILL.md",
		Tags:         []string{"writing", "editing", "clarity", "prose", "email", "docs"},
		Content: `---
name: clear-writing-editor
description: Edit drafts into clear, direct, natural prose while preserving facts and intent.
category: writing
version: 1.0.0
---

# Clear Writing Editor

Use this playbook when the user asks to polish, shorten, or clarify an email, announcement, memo, or doc.

## Rules

1. Keep every fact, number, date, and commitment intact. Never invent new claims.
2. Put the main point or ask in the opening paragraph.
3. Replace filler phrases, stacked adjectives, and hedging with plain verbs and concrete nouns.
4. Vary sentence length so the draft reads naturally aloud; avoid robotic bullet-padding.
5. Match the requested audience and tone (default: warm, professional, concise).

## Output Format

### Revised Draft
- Provide the clean edited text ready to copy and send.

### What Changed
- 2–4 brief bullets explaining the biggest clarity improvements (e.g., moved the ask to the top, cut 35% of filler, clarified deadline).

### Optional Variations
- Only if helpful, offer one shorter subject line or opening sentence.
`,
	},
	{
		ID:           "research-synthesis",
		Name:         "Research Synthesis",
		Category:     "Research",
		CategorySlug: "research",
		Summary:      "Compare sources, separate verified facts from open questions, and produce an evidence-backed brief.",
		Command:      "/research-synthesis",
		RelPath:      "skills/research/research-synthesis/SKILL.md",
		Tags:         []string{"research", "synthesis", "comparison", "sources", "analysis", "brief"},
		Content: `---
name: research-synthesis
description: Synthesize multiple notes or sources into an evidence-backed brief separating facts from open questions.
category: research
version: 1.0.0
---

# Research Synthesis

Use this playbook when the user asks to compare sources, synthesize findings, or summarize a topic with clear attribution.

## Rules

1. Lead with a direct, plain-language answer to the user's core question.
2. Distinguish clearly between **verified facts** from provided materials or checked sources, **inferences**, and **open gaps**.
3. Surface contradictions between sources explicitly instead of smoothing them over.
4. Keep quotes short and attribute each key claim to its source title or label.
5. Never fabricate citations, dates, statistics, or source details.

## Output Format

### Executive Summary
- 3–4 sentences answering the question directly.

### Key Findings & Comparison
- Group findings by theme or show a compact comparison table across options/sources.

### Contradictions & Gaps
- Note where sources disagree or where evidence is missing.

### Suggested Verification Steps
- List 2–3 targeted questions or primary sources to check next.
`,
	},
	{
		ID:           "pr-review-checklist",
		Name:         "Pull Request Reviewer",
		Category:     "Engineering",
		CategorySlug: "engineering",
		Summary:      "Review diffs or design changes for correctness, edge cases, security boundaries, and clarity.",
		Command:      "/pr-review-checklist",
		RelPath:      "skills/engineering/pr-review-checklist/SKILL.md",
		Tags:         []string{"engineering", "code review", "pull request", "pr", "security", "tests"},
		Content: `---
name: pr-review-checklist
description: Perform a structured, read-only review of code diffs or change proposals for correctness, edge cases, and safety.
category: engineering
version: 1.0.0
---

# Pull Request Reviewer

Use this playbook when the user shares a diff, patch, or technical proposal and wants a thorough, constructive review.

## Rules

1. Focus on real risks first: correctness bugs, data loss, security boundaries, race conditions, and missing error handling.
2. Distinguish **blocking issues** from **optional suggestions** so the author knows what truly needs attention.
3. Reference exact files, symbols, or behaviors from the provided diff; do not speculate about unseen code as fact.
4. Propose concise, concrete fixes rather than vague critiques.
5. Stay read-only and never ask the user to paste secrets, tokens, or production credentials into chat.

## Review Checklist

- **Correctness & edge cases**: empty inputs, nil/null handling, boundary sizes, concurrency, partial failures.
- **Security & trust boundaries**: input validation, path/URL allowlisting, auth checks, secret hygiene.
- **Maintainability**: clear naming, minimal surface area, no unnecessary abstractions.
- **Verification**: do tests cover both happy paths and failure/regression cases?

## Output Format

### Summary
- 1–2 sentences on overall readiness and the main theme of the change.

### Blockers
- Numbered list of bugs or safety issues that should be fixed before merge (or "None found").

### Suggestions & Edge Cases
- Concrete improvements and non-blocking notes.

### Test Gaps
- Missing test cases worth adding.
`,
	},
}

var curatedSkillByID = map[string]curatedSkill{}

func init() {
	for i := range curatedSkills {
		curatedSkillByID[curatedSkills[i].ID] = curatedSkills[i]
	}
}
