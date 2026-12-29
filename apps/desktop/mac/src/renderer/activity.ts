import type { ActivityRow } from "../shared/ipc";

const MAX = 200;
const DECISION: Record<string, string> = {
  asked: "you allowed",
  "allowed-by-rule": "always allowed",
  "not-asked": "asking is off",
  declined: "you declined",
  timeout: "no answer",
};
const tbody = document.getElementById("rows")!;
const empty = document.getElementById("empty")!;

function cell(text: string, cls?: string): HTMLTableCellElement {
  const td = document.createElement("td");
  td.textContent = text; // never innerHTML: args and names come from the agent
  if (cls) td.className = cls;
  return td;
}

function rowFor(r: ActivityRow): HTMLTableRowElement {
  const tr = document.createElement("tr");
  const when = new Date(r.ts);
  tr.append(
    cell(Number.isNaN(when.getTime()) ? r.ts : when.toLocaleString()),
    cell(r.agent_name || "—"),
    cell(r.tool),
    cell(r.args, "args"),
  );
  const base = r.outcome === "ok" ? "ok" : r.message ? `${r.outcome}: ${r.message}` : r.outcome;
  const res = cell(r.decision ? `${base} (${DECISION[r.decision] ?? r.decision})` : base, r.outcome === "ok" ? "ok" : "bad");
  tr.append(res);
  return tr;
}

function syncEmpty(): void {
  empty.classList.toggle("hidden", tbody.childElementCount > 0);
}

void window.azaris.activity.list().then((rows) => {
  tbody.replaceChildren(...rows.map(rowFor));
  syncEmpty();
});

window.azaris.activity.onAppend((r) => {
  tbody.prepend(rowFor(r));
  while (tbody.childElementCount > MAX) tbody.lastElementChild?.remove();
  syncEmpty();
});
