#!/usr/bin/env node
// Checks that the vendored bundles are the files published on the npm registry.
// Run it by hand: it downloads two tarballs with `npm pack`, so it is not part of `npm test`.
//
//   node scripts/verify-vendor.mjs
//
// For each package it checks the tarball against `npm view <package> dist.integrity` and against
// the integrity written in vendor/README.md, unpacks it with `tar`, and compares every vendored
// file byte for byte. Exit 0 when all match, 1 when something differs, 2 when a tool is missing.

import { execFileSync, execSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** Vendored file -> package and path inside the tarball. */
export const SOURCES = [
  { file: "pdf-lib/pdf-lib.esm.min.js", pkg: "@cantoo/pdf-lib@2.11.1", path: "package/dist/pdf-lib.esm.min.js" },
  { file: "pdfjs/pdf.min.mjs", pkg: "pdfjs-dist@6.5.438", path: "package/legacy/build/pdf.min.mjs" },
  { file: "pdfjs/pdf.worker.min.mjs", pkg: "pdfjs-dist@6.5.438", path: "package/legacy/build/pdf.worker.min.mjs" },
  { file: "pdfjs/jbig2_nowasm_fallback.js", pkg: "pdfjs-dist@6.5.438", path: "package/wasm/jbig2_nowasm_fallback.js" },
  { file: "pdfjs/openjpeg_nowasm_fallback.js", pkg: "pdfjs-dist@6.5.438", path: "package/wasm/openjpeg_nowasm_fallback.js" },
];

/** The integrity value that vendor/README.md records for a package, or null. */
export function recordedIntegrity(readme, pkg) {
  const row = readme.split("\n").find((line) => line.startsWith(`| ${pkg} |`));
  return row?.match(/`(sha512-[A-Za-z0-9+/=]+)`/)?.[1] ?? null;
}

// npm is a script on Windows, so it runs through the shell. The arguments are the fixed package
// names above and a temporary folder, each quoted.
const npm = (args) => execSync(`npm ${args.map((a) => JSON.stringify(a)).join(" ")}`, { encoding: "utf8" }).trim();

function main() {
  const readme = readFileSync(join(ROOT, "vendor/README.md"), "utf8");
  const work = mkdtempSync(join(tmpdir(), "verify-vendor-"));
  let ok = true;
  for (const pkg of [...new Set(SOURCES.map((s) => s.pkg))]) {
    const published = npm(["view", pkg, "dist.integrity"]);
    const recorded = recordedIntegrity(readme, pkg);
    const tarball = join(work, npm(["pack", pkg, "--silent", "--pack-destination", work]).split("\n").pop());
    const actual = `sha512-${createHash("sha512").update(readFileSync(tarball)).digest("base64")}`;
    const same = published === recorded && actual === published;
    console.log(`${same ? "ok  " : "FAIL"} ${pkg} integrity${same ? "" : ` (registry ${published}, README ${recorded}, tarball ${actual})`}`);
    ok &&= same;
    // Each package is unpacked into a folder of its own.
    const into = mkdtempSync(join(work, "unpacked-"));
    // A relative path, because GNU tar reads "C:\\..." as a remote host.
    execFileSync("tar", ["-xzf", join("..", basename(tarball))], { cwd: into, stdio: "ignore" });
    for (const source of SOURCES.filter((s) => s.pkg === pkg)) {
      const upstream = readFileSync(join(into, source.path));
      const local = readFileSync(join(ROOT, "vendor", source.file));
      const equal = Buffer.compare(upstream, local) === 0;
      console.log(`${equal ? "ok  " : "FAIL"} vendor/${source.file}`);
      ok &&= equal;
    }
  }
  console.log(ok ? "All vendored files match the npm registry." : "Some vendored files differ.");
  return ok ? 0 : 1;
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  try {
    process.exitCode = main();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 2;
  }
}
