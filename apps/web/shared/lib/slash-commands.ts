// Slash commands for the chat composer. Built-ins run locally in the web app;
// skill commands (one per skill installed on the agent's runtime) are sent
// through the normal chat stream with a `skill` marker so the platform tells
// Hermes to load that skill.

export interface AgentSkill {
  slug: string;
  name: string;
  description: string;
}

export interface SlashCommand {
  /** Command name without the leading slash. */
  name: string;
  description: string;
  kind: "builtin" | "skill";
  /** Hermes-CLI names that dispatch to this command (hidden from the menu). */
  aliases?: string[];
}

export const BUILTIN_COMMANDS: SlashCommand[] = [
  { name: "skills", description: "List the skills installed on this agent", kind: "builtin" },
  { name: "tools", description: "List the agent's toolsets", kind: "builtin" },
  { name: "status", description: "Show agent and runtime status", kind: "builtin" },
  { name: "memory", description: "Show what the agent remembers", kind: "builtin" },
  { name: "cron", description: "List the agent's scheduled tasks", kind: "builtin" },
  { name: "usage", description: "Show provider account usage", kind: "builtin" },
  // A menu row for a subcommand, so people find it: sending "/usage reset"
  // still parses as /usage with the argument "reset".
  { name: "usage reset", description: "Refill used-up ChatGPT limits with a banked reset", kind: "builtin" },
  { name: "sessions", description: "List recent conversations", kind: "builtin" },
  { name: "whoami", description: "Show the signed-in account", kind: "builtin" },
  { name: "restart", description: "Restart the agent", kind: "builtin", aliases: ["reboot"] },
  { name: "help", description: "Show available commands", kind: "builtin", aliases: ["commands"] },
  { name: "new", description: "Start a new conversation", kind: "builtin", aliases: ["clear", "reset"] },
  // `/goal <text>` goes to the agent as a turn that sets the goal
  // (chat-route-shell); `/goal` and `/goal stop` run here.
  { name: "goal", description: "Set a goal the agent works on by itself until it's done (20 turns; /goal 40 turns: … for more)", kind: "builtin" },
];

/** Resolves a submitted command name against names and aliases. */
export function findCommand(
  name: string,
  commands: SlashCommand[],
): SlashCommand | undefined {
  const wanted = name.toLowerCase();
  return commands.find(
    (c) =>
      c.name.toLowerCase() === wanted ||
      c.aliases?.some((a) => a.toLowerCase() === wanted),
  );
}

/** Built-ins plus one command per installed skill (built-in names win). */
export function buildCommands(skills: AgentSkill[]): SlashCommand[] {
  const taken = new Set(BUILTIN_COMMANDS.map((c) => c.name));
  const skillCommands = skills
    .filter((s) => !taken.has(s.slug.toLowerCase()))
    .map<SlashCommand>((s) => ({
      name: s.slug,
      description: s.description || s.name,
      kind: "skill",
    }));
  return [...BUILTIN_COMMANDS, ...skillCommands];
}

/**
 * Parses a submitted message as a slash command. Returns null for plain
 * messages (including a bare "/" or anything not command-shaped), which are
 * sent to the agent untouched.
 */
export function parseCommand(
  text: string,
): { name: string; args: string } | null {
  const m = /^\/([A-Za-z0-9][\w.-]*)(?:\s+([\s\S]*))?$/.exec(text.trim());
  if (!m) return null;
  return { name: m[1], args: (m[2] ?? "").trim() };
}

/**
 * Commands to show in the composer popover. Non-empty only while the user is
 * still typing the command token ("/", "/sk", …) — a space or newline after
 * the token closes the menu. A two-word row ("usage reset") keeps matching
 * once its second word is begun ("/usage r"), but never on the bare
 * "/usage " a pick leaves: Enter there must run /usage, not complete it.
 */
export function matchingCommands(
  text: string,
  commands: SlashCommand[],
): SlashCommand[] {
  const m = /^\/([\w.-]*(?: [\w.-]+)?)$/.exec(text);
  if (!m) return [];
  const prefix = m[1].toLowerCase();
  return commands.filter((c) => c.name.toLowerCase().startsWith(prefix));
}

/** Markdown body for the local /help output. */
export function helpText(commands: SlashCommand[]): string {
  const lines = commands.map(
    (c) =>
      `- \`/${c.name}\`${c.kind === "skill" ? " *(skill)*" : ""} — ${c.description}`,
  );
  return `**Available commands**\n\n${lines.join("\n")}`;
}

/** Markdown body for the local /skills output. */
export function skillsText(skills: AgentSkill[]): string {
  if (skills.length === 0) {
    return "No skills are installed on this agent (or it's asleep — start it and try again).";
  }
  const lines = skills.map(
    (s) => `- \`/${s.slug}\` — ${s.description || s.name}`,
  );
  return `**Installed skills**\n\n${lines.join("\n")}\n\nInvoke one with \`/<skill> your request\`.`;
}
