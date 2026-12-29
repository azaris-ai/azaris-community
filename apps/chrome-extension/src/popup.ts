// Toolbar popup: connection status + where to turn Chrome access on.

interface Status {
  connected: boolean;
  lastError: string | null;
  superseded: boolean;
  controlling: number;
  stopped: number;
  cancelled: boolean;
}

function el(id: string): HTMLElement {
  return document.getElementById(id)!;
}

async function refresh(): Promise<void> {
  let s: Status | null;
  try {
    s = (await chrome.runtime.sendMessage({ type: "status" })) as Status;
  } catch {
    s = null;
  }
  const dot = el("dot");
  const title = el("title");
  const detail = el("detail");
  if (s?.connected) {
    dot.className = "dot on";
    title.textContent = "Connected to Azaris";
    detail.textContent =
      s.controlling > 0 ? `Your agent is controlling ${s.controlling} tab${s.controlling === 1 ? "" : "s"} in the “Azaris” group.` : "Your agents work only in the “Azaris” tab group. They ask before they click or type, except agents that run on this Mac.";
  } else if (s?.superseded) {
    dot.className = "dot off";
    title.textContent = "In use by another Chrome";
    detail.textContent = "Azaris is connected to the extension in another Chrome profile or browser.";
  } else {
    dot.className = "dot off";
    title.textContent = "Not connected";
    detail.textContent = "Open Azaris on this Mac. If it's already open, turn on Chrome in Settings → Your computer.";
  }
  const stopped = el("stopped");
  stopped.hidden = !s || (s.stopped === 0 && !s.cancelled);
  el("stopped-text").textContent = s && s.stopped > 0 ? `You stopped Azaris on ${s.stopped} tab${s.stopped === 1 ? "" : "s"}.` : "You stopped Azaris in this Chrome.";
}

el("reset").addEventListener("click", async () => {
  await chrome.runtime.sendMessage({ type: "reset_stopped" }).catch(() => {});
  await refresh();
});
el("retry").addEventListener("click", async () => {
  await chrome.runtime.sendMessage({ type: "reconnect" }).catch(() => {});
  setTimeout(() => void refresh(), 800);
});

void refresh();
