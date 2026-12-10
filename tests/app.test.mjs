// Checks on the page as a whole: no network, complete translations, local server.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { request } from "node:http";
import { MESSAGES, translate, errorKey } from "../app/i18n.js";
import { stem, formatSize } from "../app/names.js";
import { crc32, zipParts } from "../app/zip.js";
import { createAppServer } from "../scripts/serve.mjs";

const root = new URL("../", import.meta.url);
const read = (path) => readFileSync(new URL(path, root), "utf8");
const html = read("index.html");
const appFiles = readdirSync(new URL("app/", root)).map((name) => `app/${name}`);

test("the Content Security Policy blocks every network connection", () => {
  const policy = html.match(/http-equiv="Content-Security-Policy" content="([^"]+)"/)[1];
  const rules = Object.fromEntries(policy.split(";").map((r) => r.trim().split(/\s+/)).map(([k, ...v]) => [k, v.join(" ")]));
  assert.equal(rules["default-src"], "'none'");
  assert.equal(rules["connect-src"], "'none'");
  assert.equal(rules["worker-src"], "'none'");
  assert.equal(rules["form-action"], "'none'");
  assert.equal(rules["script-src"], "'self'");
  assert.equal(rules["style-src"], "'self'");
  assert.doesNotMatch(policy, /unsafe|https?:|\*/);
});

test("the app's own files load nothing from outside and build no HTML from text", () => {
  for (const file of [...appFiles, "css/styles.css"]) {
    const text = read(file);
    assert.doesNotMatch(text, /https?:\/\//, file);
    assert.doesNotMatch(text, /\b(fetch|XMLHttpRequest|WebSocket|sendBeacon|EventSource)\b/, file);
    assert.doesNotMatch(text, /innerHTML|insertAdjacentHTML|outerHTML|\beval\(|new Function/, file);
  }
  assert.deepEqual(html.match(/https?:\/\/[^"' <]+/g), ["https://malik7mb7.com/en/"]);
  assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)|\son[a-z]+=|\sstyle=/);
});

test("vendored files match their checksums", () => {
  const lines = read("vendor/SHA256SUMS").trim().split("\n");
  assert.equal(lines.length, 5);
  for (const line of lines) {
    const [sum, path] = line.split(/\s+/);
    const bytes = readFileSync(new URL(`vendor/${path}`, root));
    assert.equal(createHash("sha256").update(bytes).digest("hex"), sum, path);
  }
});

test("both languages hold the same messages with the same placeholders", () => {
  assert.deepEqual(Object.keys(MESSAGES.ar).sort(), Object.keys(MESSAGES.en).sort());
  const names = (text) => (text.match(/\{\w+\}/g) ?? []).sort();
  for (const [key, text] of Object.entries(MESSAGES.en)) {
    assert.ok(MESSAGES.ar[key].trim(), key);
    assert.deepEqual(names(MESSAGES.ar[key]), names(text), key);
  }
});

test("every key the page and the code use has a message", () => {
  const keys = [...html.matchAll(/data-i18n(?:-label)?="(\w+)"/g)].map((m) => m[1]);
  const code = appFiles.filter((f) => f !== "app/i18n.js").map(read).join("\n");
  keys.push(...[...code.matchAll(/\bt\("(\w+)"|add\("(warn\w+)"|button\("(\w+)"|\btext\("(\w+)"/g)].map((m) => m[1] ?? m[2] ?? m[3] ?? m[4]));
  const errors = [...code.matchAll(/ToolError\("(\w+)"|error: "(\w+)"|"(memory)" : "(unreadable)"/g)]
    .flatMap((m) => m.slice(1).filter(Boolean));
  keys.push(...errors.map(errorKey));
  assert.ok(keys.length > 60);
  for (const key of keys) assert.ok(MESSAGES.en[key], `missing message: ${key}`);
});

test("translate fills placeholders and keeps them isolated from the sentence", () => {
  assert.equal(translate("en", "errTooLarge", { name: "a.pdf", max: 300 }).includes("⁨a.pdf⁩"), true);
  assert.equal(translate("ar", "merge"), "دمج");
});

test("output file names are safe and keep Arabic", () => {
  assert.equal(stem("عقد الإيجار.PDF"), "عقد الإيجار");
  assert.equal(stem("../..\\a:b?.pdf"), "_.._a_b_");
  assert.equal(stem("‮fdp.exe.pdf"), "_fdp.exe");
  assert.equal(stem(".pdf"), "document");
  assert.equal(formatSize(512), "512 B");
  assert.equal(formatSize(1536), "1.5 KB");
  assert.equal(formatSize(3 * 1024 * 1024, "ar"), "3.0 م.ب");
});

test("the ZIP file lists every part with its checksum and position", () => {
  assert.equal(crc32(new TextEncoder().encode("123456789")), 0xcbf43926);
  const files = [{ name: "a.pdf", bytes: new Uint8Array([1, 2, 3]) }, { name: "ب.pdf", bytes: new Uint8Array([4]) }];
  const zip = Buffer.concat(zipParts(files));
  const end = zip.length - 22;
  assert.equal(zip.readUInt32LE(end), 0x06054b50);
  assert.equal(zip.readUInt16LE(end + 10), 2);
  let at = zip.readUInt32LE(end + 16);
  for (const file of files) {
    assert.equal(zip.readUInt32LE(at), 0x02014b50);
    assert.equal(zip.readUInt32LE(at + 16), crc32(file.bytes));
    const nameLength = zip.readUInt16LE(at + 28);
    assert.equal(zip.toString("utf8", at + 46, at + 46 + nameLength), file.name);
    const local = zip.readUInt32LE(at + 42);
    assert.equal(zip.readUInt32LE(local), 0x04034b50);
    const start = local + 30 + zip.readUInt16LE(local + 26);
    assert.deepEqual([...zip.subarray(start, start + file.bytes.length)], [...file.bytes]);
    at += 46 + nameLength;
  }
});

test("the local server serves the app's files and nothing else", async (t) => {
  const server = createAppServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const get = (path, method = "GET") => new Promise((resolve, reject) => {
    request({ host: "127.0.0.1", port: server.address().port, path, method }, (res) => {
      res.resume();
      resolve([res.statusCode, res.headers["content-type"]]);
    }).on("error", reject).end();
  });
  assert.deepEqual(await get("/"), [200, "text/html; charset=utf-8"]);
  assert.deepEqual(await get("/app/main.js?x=1"), [200, "text/javascript; charset=utf-8"]);
  assert.deepEqual(await get("/vendor/pdfjs/pdf.min.mjs"), [200, "text/javascript; charset=utf-8"]);
  for (const path of ["/package.json", "/tests/app.test.mjs", "/app/../package.json", "/vendor/pdfjs/%2e%2e/%2e%2e/package.json", "/.git/config"]) {
    assert.equal((await get(path))[0], 404, path);
  }
  assert.equal((await get("/", "POST"))[0], 404);
});
