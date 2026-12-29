// The Chromium that comes with Hermes, and how it runs on the agents' computer.
import { execFileSync } from "node:child_process";
import { readdirSync } from "node:fs";
import path from "node:path";
import { NOT_WEBDRIVER, noAzaris } from "../browser/chromeFlags";

const TOOLS = "/opt/hermes/tools";

export function findChromium(given?: string): { path: string; version: string } {
  const found = given ?? newest(TOOLS);
  if (!found) throw new Error("There is no browser on this computer.");
  const version = /(\d+)\.\d+\.\d+/.exec(execFileSync(found, ["--version"], { encoding: "utf8", timeout: 20_000 }))?.[1];
  if (!version) throw new Error("The browser didn't start.");
  return { path: found, version };
}

function newest(tools: string): string | null {
  const names = readdirSync(tools).filter((n) => n.startsWith("chromium-"));
  names.sort((a, b) => parseInt(b.slice(9), 10) - parseInt(a.slice(9), 10));
  for (const name of names) {
    const inside = readdirSync(path.join(tools, name)).find((n) => n.startsWith("chrome-linux"));
    if (inside) return path.join(tools, name, inside, "chrome");
  }
  return null;
}

export function browserFlags(version: string, profile: string): string[] {
  return [
    "--headless=new",
    "--remote-debugging-pipe",
    // Containers don't let Chromium make its own sandbox. The agent's user on
    // this computer is what holds a page in (SECURITY.md).
    "--no-sandbox",
    "--disable-dev-shm-usage",
    "--disable-gpu",
    `--user-data-dir=${profile}`,
    "--password-store=basic",
    "--no-first-run",
    "--no-default-browser-check",
    // The page gets 143 less than the window's height.
    "--window-size=1280,943",
    "--disk-cache-size=100000000",
    "--renderer-process-limit=6",
    // Nothing to Google that the owner didn't ask for.
    "--disable-background-networking",
    "--disable-component-update",
    "--disable-sync",
    "--disable-domain-reliability",
    "--disable-breakpad",
    // The owner signs in here themselves, and sites send "HeadlessChrome" away.
    `--user-agent=Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${version}.0.0.0 Safari/537.36`,
    NOT_WEBDRIVER,
    noAzaris(),
  ];
}
