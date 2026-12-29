import type { AgentChromeStatus, SettingsPatch, SettingsView } from "../shared/ipc";

const $ = (id: string) => document.getElementById(id)!;
const box = (id: string) => $(id) as HTMLInputElement;

let confirmingDisconnect = false;
let reimporting = false;

function agentChromeStatusText(s: AgentChromeStatus | null): string {
  if (!s) return "Not started yet";
  if (s.seeded) {
    const d = new Date(s.at);
    return Number.isNaN(d.getTime()) ? "Logins imported" : `Logins imported ${d.toLocaleDateString("en-US", { month: "short", day: "numeric" })}`;
  }
  if (s.reason === "chrome_open") return "Your logins weren't imported because Chrome was open — quit Chrome and click Re-import.";
  return "Your logins couldn't be imported — click Re-import to try again.";
}

function li(text: string, button: string, onClick: () => void, sub?: string): HTMLLIElement {
  const item = document.createElement("li");
  const label = document.createElement("span");
  label.className = "grow";
  label.textContent = text; // never innerHTML: agent names come from the server
  if (sub) {
    const s = document.createElement("span");
    s.className = "muted small";
    s.textContent = ` ${sub}`;
    label.append(s);
  }
  const b = document.createElement("button");
  b.textContent = button;
  b.addEventListener("click", onClick);
  item.append(label, b);
  return item;
}

function render(v: SettingsView): void {
  $("account").textContent = v.paired
    ? `${v.status}${v.accountEmail ? ` — ${v.accountEmail}` : ""}`
    : "Not connected to an Azaris account.";
  box("paused").checked = v.paused;
  box("paused").disabled = !v.paired && !v.paused;

  $("roots").replaceChildren(
    ...v.roots.map((r) => li(r.path, "Remove", () => void window.azaris.settings.removeFolder(r.path).then(render), r.missing ? "(missing)" : undefined)),
  );
  if (v.roots.length === 0) {
    const empty = document.createElement("li");
    empty.className = "muted small";
    empty.textContent = "No folders shared.";
    $("roots").replaceChildren(empty);
  }
  $("notice").textContent = v.notice ?? "";
  $("notice").classList.toggle("hidden", !v.notice);

  box("readFiles").checked = v.readFiles;
  box("changeFiles").checked = v.changeFiles;
  box("chrome").checked = v.browserService && v.chrome;
  box("chrome").disabled = !v.browserService;
  box("agentChrome").checked = v.browserService && v.agentChrome;
  box("agentChrome").disabled = !v.browserService || !v.chrome;
  $("agentChromeBlock").classList.toggle("hidden", !v.browserService);
  $("agentChromeStatus").textContent = agentChromeStatusText(v.agentChromeStatus);
  ($("reimportChrome") as HTMLButtonElement).disabled = reimporting || !v.browserService || !v.chrome || !v.agentChrome;
  $("reimportChrome").textContent = reimporting ? "Importing…" : "Re-import my logins";
  $("agentChromeNotice").textContent = v.agentChromeNotice ?? "";
  $("agentChromeNotice").classList.toggle("hidden", !v.agentChromeNotice);
  $("extensionStatus").classList.toggle("hidden", !v.browserService);
  $("extensionStatus").textContent = v.extensionConnected
    ? "Azaris for Chrome extension: connected — agents use your own Chrome windows"
    : "Optional: install the Azaris for Chrome extension to let agents use your own open Chrome windows instead.";
  $("chromeSoon").classList.toggle("hidden", v.browserService);

  $("rules").replaceChildren(
    ...v.rules.map((r) =>
      li(r.kind === "messages" ? `${r.agentName || "An agent"} ${r.label}` : `${r.agentName || "An agent"} ${r.kind === "browser" ? "can click and type" : "can change files"} ${r.label}`, "Revoke", () => void window.azaris.settings.revokeRule(r.id).then(render)),
    ),
  );
  $("noRules").classList.toggle("hidden", v.rules.length > 0);

  box("launchAtLogin").checked = v.launchAtLogin;
  box("launchAtLogin").disabled = !v.launchAtLoginSupported;
  $("launchLabel").textContent = v.launchAtLoginSupported ? "Launch at login" : "Launch at login (packaged builds only)";
  $("connect").classList.toggle("hidden", v.paired);
  $("disconnect").classList.toggle("hidden", !v.paired);
  $("disconnectNote").classList.toggle("hidden", !v.paired);
  if (!v.paired) confirmingDisconnect = false;
  $("disconnect").textContent = confirmingDisconnect ? "Click again to disconnect" : "Disconnect this Mac…";
}

function bindSwitch(id: keyof SettingsPatch): void {
  box(id).addEventListener("change", () => {
    void window.azaris.settings.update({ [id]: box(id).checked }).then(render);
  });
}

for (const id of ["paused", "readFiles", "changeFiles", "chrome", "agentChrome", "launchAtLogin"] as const) bindSwitch(id);
$("addFolder").addEventListener("click", () => void window.azaris.settings.addFolder().then(render));
$("reimportChrome").addEventListener("click", () => {
  reimporting = true;
  ($("reimportChrome") as HTMLButtonElement).disabled = true;
  $("reimportChrome").textContent = "Importing…";
  void window.azaris.settings
    .reimportChrome()
    .finally(() => (reimporting = false))
    .then(render);
});
$("activity").addEventListener("click", () => void window.azaris.settings.openActivity());
$("connect").addEventListener("click", () => void window.azaris.settings.connect());
$("disconnect").addEventListener("click", () => {
  if (!confirmingDisconnect) {
    confirmingDisconnect = true;
    $("disconnect").textContent = "Click again to disconnect";
    setTimeout(() => {
      confirmingDisconnect = false;
      $("disconnect").textContent = "Disconnect this Mac…";
    }, 5000);
    return;
  }
  confirmingDisconnect = false;
  void window.azaris.settings.disconnect().then(render);
});

window.azaris.settings.onChange(render);
void window.azaris.settings.get().then(render);
