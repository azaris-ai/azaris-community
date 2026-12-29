// Finding the built helper and the hosting program's source from a test.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

/** Built by scripts/build-helper.mjs. Tests that run it skip without it. */
export const HELPER = path.join(__dirname, "../../dist/mac-helper/azaris-helper");

const azarisd = path.join(__dirname, "../../../../services/azarisd");
/** The hosting program is a part of its own; a checkout without it can't be compared with. */
export const hasAzarisd = existsSync(azarisd);

/** The Go file of the hosting program that holds `marker`. */
export function azarisdSource(marker: string): string {
  for (const f of readdirSync(azarisd, { recursive: true, encoding: "utf8" })) {
    if (!f.endsWith(".go") || f.endsWith("_test.go")) continue;
    const text = readFileSync(path.join(azarisd, f), "utf8");
    if (text.includes(marker)) return text;
  }
  throw new Error(`No Go file in services/azarisd has ${marker}`);
}
