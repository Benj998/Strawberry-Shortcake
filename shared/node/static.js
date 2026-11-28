// Node-only (do not import from the browser). Static file serving shared by
// Part A's server/index.js and Part B's tools/mock-server.js, so both expose the
// SAME URL layout and client code works unchanged against either:
//
//   /                -> client/index.html
//   /spectate.html   -> client/spectate.html       (any other path -> client/<path>)
//   /shared/<path>   -> shared/<path>
//   /fixtures/<path> -> fixtures/<path>
//
// Client modules import shared code with RELATIVE paths (e.g. "../shared/config.js"
// from client/main.js, "../../shared/math.js" from client/lib/x.js). Those resolve to
// /shared/... in the browser and to the repo's shared/ folder in Node tests.

import { readFile } from "node:fs/promises";
import { join, normalize, resolve, sep, extname, dirname } from "node:path";
import { fileURLToPath } from "node:url";

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

export const MIME = Object.freeze({
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".wav": "audio/wav",
  ".ico": "image/x-icon",
});

const MOUNTS = [
  ["/shared/", "shared"],
  ["/fixtures/", "fixtures"],
  ["/", "client"],
];

/**
 * Maps a URL path to an absolute file path, or null if it escapes its mount
 * or points at Node-only code. Pure, so it can be unit tested.
 */
export function resolveStaticPath(urlPath, root = REPO_ROOT) {
  let p;
  try {
    p = decodeURIComponent(urlPath.split("?")[0].split("#")[0]);
  } catch {
    return null;
  }
  if (p.includes("\0")) return null;
  if (p === "/" || p === "") p = "/index.html";
  for (const [prefix, dir] of MOUNTS) {
    if (!p.startsWith(prefix)) continue;
    const base = resolve(root, dir);
    const file = normalize(join(base, p.slice(prefix.length)));
    if (file !== base && !file.startsWith(base + sep)) return null;
    if (dir === "shared" && file.startsWith(join(base, "node") + sep)) return null;
    return file;
  }
  return null;
}

/**
 * Returns an http request handler. Use it as the whole handler, or call it first
 * and fall through when it returns false.
 *   const serve = createStaticHandler();
 *   http.createServer(async (req, res) => { if (!(await serve(req, res))) { res.writeHead(404); res.end(); } });
 */
export function createStaticHandler(root = REPO_ROOT) {
  return async function serveStatic(req, res) {
    if (req.method !== "GET" && req.method !== "HEAD") return false;
    const file = resolveStaticPath(new URL(req.url, "http://x").pathname, root);
    if (!file) {
      res.writeHead(403);
      res.end();
      return true;
    }
    try {
      const body = await readFile(file);
      res.writeHead(200, {
        "content-type": MIME[extname(file)] || "application/octet-stream",
        "cache-control": "no-store",
      });
      res.end(req.method === "HEAD" ? undefined : body);
      return true;
    } catch {
      return false;
    }
  };
}
