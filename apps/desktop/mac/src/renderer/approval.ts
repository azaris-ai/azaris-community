import type { ApprovalAnswer } from "../shared/ipc";

const $ = (id: string) => document.getElementById(id)!;

void window.azaris.approval.get().then((p) => {
  if (!p) return;
  // textContent only: every string here comes from the agent's call.
  const agent = p.agentName || "Your agent";
  $("agent").textContent = agent;
  $("action").textContent = p.action ?? p.summary;
  $("summary").textContent = p.action ? p.summary : "";
  $("tool").textContent = p.tool;
  if (p.detail) {
    $("detail").textContent = p.detail;
    $("detail").classList.remove("hidden");
  }
  if (p.allowAlways) {
    $("always").textContent = `Always allow ${agent}${p.alwaysLabel ? ` ${p.alwaysLabel}` : ""}`;
    $("always").classList.remove("hidden");
  }
  // Say so while part of the request is out of view.
  const boxes = [$("summary"), $("detail")];
  const more = () => $("more").classList.toggle("hidden", boxes.every((b) => b.scrollTop + b.clientHeight >= b.scrollHeight - 4));
  for (const b of boxes) b.addEventListener("scroll", more);
  window.addEventListener("resize", more);
  more();
  const answer = (d: ApprovalAnswer) => void window.azaris.approval.answer(p.id, d);
  $("allow").addEventListener("click", () => answer("allow"));
  $("always").addEventListener("click", () => answer("allow_always"));
  $("deny").addEventListener("click", () => answer("deny"));
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") answer("deny");
  });
  const tick = () => {
    $("left").textContent = String(Math.max(0, Math.ceil((p.expiresAt - Date.now()) / 1000)));
  };
  tick();
  setInterval(tick, 1000);
});
