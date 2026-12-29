import type { PairingView } from "../shared/ipc";

const $ = (id: string) => document.getElementById(id)!;

function render(v: PairingView): void {
  const status = $("status");
  status.className = "muted";
  $("codeBox").classList.toggle("hidden", !(v.status === "waiting" && v.userCode));
  $("open").classList.toggle("hidden", v.status !== "waiting");
  $("cancel").textContent = v.status === "waiting" || v.status === "starting" ? "Cancel" : "Close";
  if (v.userCode) $("code").textContent = v.userCode;
  if (v.fingerprint) $("fp").textContent = v.fingerprint;
  switch (v.status) {
    case "starting":
      status.textContent = "Starting…";
      break;
    case "waiting":
      status.textContent = "Waiting for approval in your browser…";
      break;
    case "paired":
      $("title").textContent = "Connected";
      status.className = "ok";
      status.textContent = v.accountEmail ? `This Mac is connected to ${v.accountEmail}.` : "This Mac is connected.";
      break;
    default:
      status.className = "bad";
      status.textContent = v.message ?? "Pairing didn't finish.";
  }
}

$("open").addEventListener("click", () => void window.azaris.pairing.openBrowser());
$("cancel").addEventListener("click", () => void window.azaris.pairing.cancel());
window.azaris.pairing.onUpdate(render);
void window.azaris.pairing.get().then(render);
