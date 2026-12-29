// Builds the extension into dist/preview, or dist/official with --official.
// Either folder loads unpacked at chrome://extensions.
//
// The two builds talk to different apps. The preview reaches a copy of Azaris
// built from source, and the official one reaches the released Mac app, so
// both can be installed in one Chrome without taking each other's connection.
// apps/desktop/identity.cjs holds the names and the ID each app accepts.
import { build, context } from "esbuild";
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import desktop from "../../desktop/identity.cjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const read = (file) => readFileSync(join(root, file), "utf8");

/** The manifest for one build. */
export function manifestFor(official) {
  const manifest = { ...JSON.parse(read("manifest.json")), version: JSON.parse(read("package.json")).version };
  // The Chrome Web Store gives its copy an ID and refuses a manifest with a key.
  if (official) return manifest;
  return {
    ...manifest,
    name: manifest.name + " Preview",
    // Chrome works out the ID from this public key, so it's the same on every
    // computer. Nobody needs the private half: the folder is loaded unpacked.
    key: read("preview-id.pub").replace(/-----[^-]+-----|\s/g, ""),
  };
}

export async function buildExtension({ official = false, watch = false } = {}) {
  const out = join(root, "dist", official ? "official" : "preview");
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, "manifest.json"), JSON.stringify(manifestFor(official), null, 2) + "\n");
  cpSync(join(root, "static"), out, { recursive: true });
  cpSync(join(root, "../../LICENSE"), join(out, "LICENSE.txt"));
  const { nativeHost } = desktop.stampedIdentity("darwin", { azarisOfficialRelease: official });
  const options = {
    entryPoints: { background: join(root, "src/background.ts"), popup: join(root, "src/popup.ts") },
    outdir: out,
    bundle: true,
    format: "iife",
    platform: "browser",
    target: "chrome116",
    define: { __AZARIS_NATIVE_HOST__: JSON.stringify(nativeHost) },
    // Kept out of the official build, which is the one people install.
    sourcemap: !official,
    logLevel: "warning",
  };
  if (watch) await (await context(options)).watch();
  else await build(options);
  return out;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const watch = process.argv.includes("--watch");
  const out = await buildExtension({ official: process.argv.includes("--official"), watch });
  console.log((watch ? "watching, output in " : "built ") + out);
}
