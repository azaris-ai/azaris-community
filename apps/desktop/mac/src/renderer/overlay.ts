import type { OverlayView } from "../shared/ipc";

const who = document.getElementById("who")!;
const show = (v: OverlayView | null) => {
  // textContent only: the name comes from the agent's call.
  who.textContent = `${v?.agentName || "Your agent"} is using your screen`;
};
void window.azaris.overlay.get().then(show);
window.azaris.overlay.onUpdate(show);
document.getElementById("pause")!.addEventListener("click", () => void window.azaris.overlay.pause());
