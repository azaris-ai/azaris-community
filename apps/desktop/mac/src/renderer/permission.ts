import type { PermissionGuideView } from "../shared/ipc";

const $ = (id: string) => document.getElementById(id)!;
const hide = (id: string, hidden: boolean) => $(id).classList.toggle("hidden", hidden);

function show(v: PermissionGuideView | null): void {
  if (!v) return;
  $("step").textContent = v.total > 1 ? `Step ${v.step} of ${v.total}` : "One quick step";
  $("title").textContent = v.title;
  $("app").textContent = v.app;
  $("why").textContent = v.why;
  const steps = $("steps");
  steps.replaceChildren(
    ...v.steps.map((s) => {
      const li = document.createElement("li");
      li.textContent = s;
      return li;
    }),
  );
  hide("todo", v.granted);
  hide("done", !v.granted);
  hide("drag", !v.draggable || v.granted);
  // A restart only matters for Screen Recording and Full Disk Access: offer
  // it as the way out once it's on, or as a quiet link while macOS hasn't
  // said so yet (it may only notice after a relaunch).
  hide("restartLink", v.granted || !v.restart);
  hide("restartWhy", !(v.granted && v.restart));
  hide("restart", !(v.granted && v.restart));
  $("doneText").textContent = `${v.title.replace(/^(Turn on|Allow) /, "")} is on.${v.granted && !v.restart && v.more ? " Next one…" : ""}`;
  $("later").textContent = v.granted && v.restart ? (v.more ? "Next" : "Later") : "Close";
}

void window.azaris.permission.get().then(show);
window.azaris.permission.onUpdate(show);
$("drag").addEventListener("dragstart", (e) => {
  e.preventDefault();
  window.azaris.permission.drag();
});
$("restart").addEventListener("click", () => void window.azaris.permission.restart());
$("restartLink").addEventListener("click", () => void window.azaris.permission.restart());
$("later").addEventListener("click", () => {
  if ($("later").textContent === "Next") void window.azaris.permission.next();
  else void window.azaris.permission.close();
});
