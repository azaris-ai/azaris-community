// Our pages are served from azaris-app://renderer/<file>, not file://. The
// GrantFileProtocolExtraPrivileges fuse is off (packaging.cjs),
// which stops file:// pages from reading other local files (fetch, frames) and
// also stops file:// from reading inside app.asar; this handler serves exactly
// the files in dist/mac/renderer and nothing else.

import { promises as fsp } from "node:fs";
import path from "node:path";

export const APP_SCHEME = "azaris-app";
export const RENDERER_ORIGIN = `${APP_SCHEME}://renderer`;

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
};

/** The file under `rendererDir` that `url` names, or null if it's anything else. */
export function rendererFile(rendererDir: string, url: string): string | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.protocol !== `${APP_SCHEME}:` || u.host !== "renderer" || u.username || u.password || u.port) return null;
  let rel: string;
  try {
    rel = decodeURIComponent(u.pathname);
  } catch {
    return null;
  }
  // One flat directory: a bare file name with a known extension.
  const name = rel.replace(/^\//, "");
  if (!/^[A-Za-z0-9_-]+\.[a-z]+$/.test(name) || !(path.extname(name) in TYPES)) return null;
  return path.join(rendererDir, name);
}

/** protocol.handle callback body: the file's bytes with its type, else 404. */
export async function serveRenderer(rendererDir: string, url: string): Promise<Response> {
  const file = rendererFile(rendererDir, url);
  if (!file) return new Response("Not found", { status: 404 });
  try {
    const body = await fsp.readFile(file);
    return new Response(new Uint8Array(body), {
      status: 200,
      headers: { "content-type": TYPES[path.extname(file)]!, "x-content-type-options": "nosniff" },
    });
  } catch {
    return new Response("Not found", { status: 404 });
  }
}

export function pageUrl(page: string): string {
  return `${RENDERER_ORIGIN}/${page}.html`;
}
