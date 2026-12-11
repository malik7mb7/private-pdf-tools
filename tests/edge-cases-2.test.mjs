// More edge cases, each with a sample that showed the problem.
import { test } from "node:test";
import assert from "node:assert/strict";
import { deflateSync } from "node:zlib";
import { request } from "node:http";
import { readFileSync } from "node:fs";
import { PDFDocument, PDFName, PDFString, PDFRawStream } from "../vendor/pdf-lib/pdf-lib.esm.min.js";
import { loadPdf } from "../app/pdf-load.js";
import { splitDoc, mergeDocs } from "../app/pdf-pages.js";
import { stampSignature } from "../app/pdf-sign.js";
import { LIMITS } from "../app/limits.js";
import { focusAfter } from "../app/focus.js";
import { stem } from "../app/names.js";
import { textDirection } from "../app/signature.js";
import { createAppServer } from "../scripts/serve.mjs";
import { makePdf, everything, pageContent, png } from "./helpers.mjs";

const open = async (bytes) => (await loadPdf(bytes)).doc;
const reload = (bytes) => PDFDocument.load(bytes, { updateMetadata: false });
const name = (text) => PDFName.of(text);
const hex = (text) => Buffer.from(text, "latin1").toString("hex").toUpperCase();

/** Page 2 draws a form that holds a secret, through a resource dictionary that a push button icon on page 1 also lists. */
async function iconSharesResources() {
  return makePdf(["public", "private"], {
    edit(doc) {
      const { context } = doc;
      const [first, second] = doc.getPages();
      const secret = context.register(context.flateStream("(SECRET-icon) Tj", { Type: "XObject", Subtype: "Form", BBox: [0, 0, 9, 9] }));
      second.node.addContentStream(context.register(context.flateStream("/Other Do")));
      const resources = second.node.Resources();
      resources.set(name("XObject"), context.obj({ Other: secret }));
      const shared = context.register(resources);
      second.node.set(name("Resources"), shared);
      const icon = context.register(context.flateStream("0 0 9 9 re f", { Type: "XObject", Subtype: "Form", BBox: [0, 0, 9, 9], Resources: shared }));
      const button = context.register(context.obj({
        Type: "Annot", Subtype: "Widget", FT: "Btn", Ff: 65536, T: PDFString.of("button"), Rect: [0, 0, 20, 20], P: first.ref, MK: { I: icon },
      }));
      first.node.addAnnot(button);
      doc.catalog.set(name("AcroForm"), context.obj({ Fields: [button] }));
    },
  });
}

test("split leaves behind what a push button icon reaches through a shared dictionary", async () => {
  const bytes = await iconSharesResources();
  assert.ok((await everything(bytes)).includes("SECRET-icon"));
  const [out] = await splitDoc(await open(bytes), [[0]]);
  const after = await everything(out);
  assert.equal(after.includes("SECRET-icon"), false);
  // The button and its icon are still there.
  const doc = await reload(out);
  const button = doc.context.lookup(doc.context.lookup(doc.getPage(0).node.get(name("Annots"))).get(0));
  assert.ok(doc.context.lookup(doc.context.lookup(button.get(name("MK"))).get(name("I"))).dict);
  const [other] = await splitDoc(await open(bytes), [[1]]);
  assert.ok((await everything(other)).includes("SECRET-icon"), "page 2 keeps what it draws");
});

test("split leaves behind a note of another page that a reply on a chosen page points to", async () => {
  const bytes = await makePdf(["public", "private"], {
    edit(doc) {
      const { context } = doc;
      const [first, second] = doc.getPages();
      // The note belongs to page 2 but no page lists it, so hiding page 2 does not reach it.
      const note = context.register(context.obj({
        Type: "Annot", Subtype: "Text", Rect: [0, 0, 9, 9], P: second.ref, Contents: PDFString.of("SECRET-note"),
      }));
      const popup = context.register(context.obj({ Type: "Annot", Subtype: "Popup", Rect: [0, 0, 50, 50] }));
      const reply = context.register(context.obj({
        Type: "Annot", Subtype: "Text", Rect: [0, 0, 9, 9], IRT: note, Popup: popup, Contents: PDFString.of("shown-reply"),
      }));
      context.lookup(popup).set(name("Parent"), reply);
      first.node.addAnnot(reply);
      first.node.addAnnot(popup);
    },
  });
  for (const out of [(await splitDoc(await open(bytes), [[0]]))[0], await mergeDocs([await open(bytes), await open(bytes)])]) {
    const after = await everything(out);
    assert.equal(after.includes("SECRET-note"), false);
    assert.ok(after.includes("shown-reply"));
    const doc = await reload(out);
    assert.equal(doc.context.lookup(doc.getPage(0).node.get(name("Annots"))).size(), 2, "the reply and its popup stay");
  }
});

/** Revision 1 has two pages; an update appended to the file removes page 2 from the page tree. */
async function pageRemovedByUpdate() {
  const base = await makePdf(["public", "SECRET-removed"], { useObjectStreams: false });
  const doc = await reload(base);
  const pagesRef = doc.catalog.get(name("Pages"));
  const first = doc.context.lookup(pagesRef).get(name("Kids")).get(0);
  const text = Buffer.from(base).toString("latin1");
  const previous = Number(text.slice(text.lastIndexOf("startxref")).match(/\d+/)[0]);
  const body = `${pagesRef.objectNumber} 0 obj\n<< /Type /Pages /Kids [${first}] /Count 1 >>\nendobj\n`;
  const at = base.length;
  const xref = `xref\n0 1\n0000000000 65535 f \n${pagesRef.objectNumber} 1\n${String(at).padStart(10, "0")} 00000 n \n`
    + `trailer\n<< /Size ${doc.context.largestObjectNumber + 1} /Root ${doc.context.trailerInfo.Root} /Prev ${previous} >>\n`
    + `startxref\n${at + body.length}\n%%EOF\n`;
  return new Uint8Array(Buffer.concat([Buffer.from(base), Buffer.from(body + xref, "latin1")]));
}

test("a signed copy does not carry what an earlier edit removed from the file", async () => {
  const bytes = await pageRemovedByUpdate();
  assert.equal((await open(bytes)).getPageCount(), 1);
  assert.ok((await everything(bytes)).includes(hex("SECRET-removed")), "the sample keeps the old page");
  const out = await stampSignature(await open(bytes), { pageIndex: 0, place: { x: 0, y: 0, width: 0.3 }, png: png(20, 10) });
  assert.equal((await everything(out)).includes(hex("SECRET-removed")), false);
  const doc = await reload(out);
  assert.equal(doc.getPageCount(), 1);
  assert.ok(pageContent(doc, 0).includes(hex("public")));
  assert.ok(pageContent(doc, 0).includes(" Do"), "the signature is drawn");
});

/** Two pages that draw one form; the form's packed data unpacks to `size` spaces. */
async function packedForm(size) {
  const bytes = await makePdf(["one", "two", "three"], {
    edit(doc) {
      const { context } = doc;
      const packed = deflateSync(Buffer.alloc(size, 0x20));
      const form = context.register(PDFRawStream.of(
        context.obj({ Type: "XObject", Subtype: "Form", BBox: [0, 0, 9, 9], Filter: "FlateDecode", Length: packed.length }),
        new Uint8Array(packed),
      ));
      for (const page of doc.getPages()) {
        page.node.Resources().set(name("XObject"), context.obj({ Big: form }));
        page.node.addContentStream(context.register(context.flateStream("/Big Do")));
      }
    },
  });
  return bytes;
}

test("content that unpacks to too much stops a split with its own message", async () => {
  const limits = { ...LIMITS, maxContentBytes: 64 * 1024, maxContentTotalBytes: 160 * 1024 };
  const reason = (error) => error.code === "contentTooLarge";
  // One stream larger than allowed. It is not unpacked whole.
  await assert.rejects(splitDoc(await open(await packedForm(1024 * 1024)), [[0]], undefined, { limits }), reason);
  // Each file of a split reads the stream again; together they pass the total.
  const parts = await packedForm(60 * 1024);
  const [one] = await splitDoc(await open(parts), [[0]], undefined, { limits });
  assert.ok(pageContent(await reload(one), 0).includes("/Big Do"));
  await assert.rejects(splitDoc(await open(parts), [[0], [1], [2]], undefined, { limits }), reason);
  // A split that keeps every page reads nothing.
  assert.equal((await splitDoc(await open(parts), [[0, 1, 2]], undefined, { limits })).length, 1);
});

test("after a change to the merge list the focus stays on a button that works", () => {
  assert.deepEqual(focusAfter("moveUp", 2, 4), { index: 1, key: "moveUp" });
  assert.deepEqual(focusAfter("moveUp", 1, 4), { index: 0, key: "moveDown" });
  assert.deepEqual(focusAfter("moveDown", 1, 4), { index: 2, key: "moveDown" });
  assert.deepEqual(focusAfter("moveDown", 2, 4), { index: 3, key: "moveUp" });
  assert.deepEqual(focusAfter("remove", 3, 3), { index: 2, key: "remove" });
  assert.deepEqual(focusAfter("remove", 0, 1), { index: 0, key: "remove" });
  assert.equal(focusAfter("remove", 0, 0), null);
  const main = readFileSync(new URL("../app/main.js", import.meta.url), "utf8");
  assert.match(main, /aria-describedby/);
});

test("file names lose every character that can reorder how they are shown", () => {
  assert.equal(stem("تقرير\u061C2026.pdf"), "تقرير_2026");
  assert.equal(stem("a b c.pdf"), "a_b_c");
});

test("a typed name in Arabic presentation forms is written right to left", () => {
  assert.equal(textDirection("سامي"), "rtl");
  assert.equal(textDirection("ﺳﺎﻣﻲ"), "rtl");
  assert.equal(textDirection("Sami"), "ltr");
});

test("the local server forbids framing and repeats the page's policy as a header", async (t) => {
  const server = createAppServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const headers = await new Promise((resolve, reject) => {
    request({ host: "127.0.0.1", port: server.address().port, path: "/" }, (res) => {
      res.resume();
      resolve(res.headers);
    }).on("error", reject).end();
  });
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const policy = html.match(/http-equiv="Content-Security-Policy" content="([^"]+)"/)[1];
  assert.equal(headers["content-security-policy"], `${policy}; frame-ancestors 'none'`);
  assert.equal(headers["x-frame-options"], "DENY");
  assert.equal(headers["referrer-policy"], "no-referrer");
});

test("merge list buttons made while files are still loading stay off until the job ends", () => {
  const main = readFileSync(new URL("../app/main.js", import.meta.url), "utf8");
  const draw = main.slice(main.indexOf("function drawMergeList("), main.indexOf("\n}\n", main.indexOf("function drawMergeList(")));
  assert.match(draw, /disabled: disabled \|\| busy/);
  const job = main.slice(main.indexOf("async function job("), main.indexOf("\n}\n", main.indexOf("async function job(")));
  // After the job the list is drawn again, so its buttons come back on.
  assert.match(job.slice(job.indexOf("finally")), /busy = false;[\s\S]*drawMergeList\(\)/);
});
