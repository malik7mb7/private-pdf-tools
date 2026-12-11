#!/usr/bin/env node
// A small static server for this folder, for this computer only. Zero dependencies.

import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { readFileSync, realpathSync } from "node:fs";
import { dirname, join, extname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css" };
// Only the app's own files are served.
const ALLOWED = /^\/(index\.html|app\/[a-z0-9-]+\.js|css\/[a-z0-9-]+\.css|vendor\/(pdf-lib|pdfjs)\/[A-Za-z0-9_.-]+\.m?js)$/;

/**
 * The policy of index.html, sent again as a header with what a <meta> tag cannot say:
 * no other site may show the page in a frame.
 */
// Each of the browser apps by malik7mb7 has its own port. The browser keeps saved settings
// per address (host and port), so two apps on one address would share them.
export const DEFAULT_PORT = 8096;

export function securityHeaders(root = ROOT) {
  const html = readFileSync(join(root, "index.html"), "utf8");
  const policy = html.match(/http-equiv="Content-Security-Policy" content="([^"]+)"/)[1];
  return {
    "content-security-policy": `${policy}; frame-ancestors 'none'`,
    "x-frame-options": "DENY",
    "referrer-policy": "no-referrer",
  };
}

export function createAppServer(root = ROOT) {
  const headers = securityHeaders(root);
  return createServer(async (req, res) => {
    const path = req.url.split("?")[0].replace(/^\/$/, "/index.html");
    const notFound = () => res.writeHead(404, { "content-type": "text/plain" }).end("Not found");
    if ((req.method !== "GET" && req.method !== "HEAD") || !ALLOWED.test(path)) return notFound();
    try {
      const body = await readFile(join(root, path));
      res.writeHead(200, {
        ...headers,
        "content-type": `${TYPES[extname(path)]}; charset=utf-8`,
        "x-content-type-options": "nosniff",
        "cache-control": "no-cache",
      });
      res.end(req.method === "HEAD" ? undefined : body);
    } catch {
      notFound();
    }
  });
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  const port = Number(process.env.PORT) || DEFAULT_PORT;
  createAppServer()
    .on("error", (error) => {
      console.error(error.code === "EADDRINUSE" ? `Port ${port} is in use. Set the PORT variable to another number.` : error.message);
      process.exitCode = 1;
    })
    .listen(port, "127.0.0.1", () => console.log(`Open http://127.0.0.1:${port}/`));
}
