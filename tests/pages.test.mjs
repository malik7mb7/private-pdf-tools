import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFDocument, PDFName, degrees } from "../vendor/pdf-lib/pdf-lib.esm.min.js";
import { loadPdf } from "../app/pdf-load.js";
import { mergeDocs, splitDoc, groupLabel } from "../app/pdf-pages.js";
import { parseRanges } from "../app/ranges.js";
import { makePdf, pageLabels, holds } from "./helpers.mjs";

const LABELS = ["one", "two", "three", "four"];
const open = async (bytes) => (await loadPdf(bytes)).doc;
const reload = (bytes) => PDFDocument.load(bytes, { updateMetadata: false });

test("page ranges", () => {
  assert.deepEqual(parseRanges("1-3, 5, 8-", 9), [[0, 1, 2], [4], [7, 8]]);
  assert.deepEqual(parseRanges("-2,4-3", 4), [[0, 1], [3, 2]]);
  assert.deepEqual(parseRanges(" ١ - ٣ ، ۵ ", 5), [[0, 1, 2], [4]]);
  assert.deepEqual(parseRanges("2–3", 3), [[1, 2]]);
});

test("bad page ranges say what is wrong", () => {
  const code = (text, pages = 5) => {
    try {
      parseRanges(text, pages);
    } catch (error) {
      return error.code;
    }
    return "accepted";
  };
  assert.equal(code(""), "rangeEmpty");
  assert.equal(code(" , "), "rangeEmpty");
  for (const text of ["a", "1.5", "-", "1 2", "1-2-3"]) assert.equal(code(text), "rangeSyntax", text);
  for (const text of ["0", "6", "1-6", "999999999"]) assert.equal(code(text), "rangeOutside", text);
});

test("merge keeps every page in the order given", async () => {
  const a = await makePdf(["one", "two"]);
  const b = await makePdf(["three"]);
  const out = await mergeDocs([await open(b), await open(a)]);
  assert.deepEqual(await pageLabels(out, LABELS), ["three", "one", "two"]);
});

test("merge needs two files", async () => {
  await assert.rejects(mergeDocs([await open(await makePdf(["one"]))]), (error) => error.code === "needTwo");
});

test("merge and split keep page size and rotation", async () => {
  const a = await makePdf(["one"], { size: [200, 500], edit: (doc) => doc.getPage(0).setRotation(degrees(90)) });
  const out = await reload(await mergeDocs([await open(a), await open(await makePdf(["two"]))]));
  assert.deepEqual(out.getPage(0).getSize(), { width: 200, height: 500 });
  assert.equal(out.getPage(0).getRotation().angle, 90);
});

test("split writes one file per group, with the pages in the order asked", async () => {
  const doc = await open(await makePdf(LABELS));
  const parts = await splitDoc(doc, [[2, 1], [3]]);
  assert.equal(parts.length, 2);
  assert.deepEqual(await pageLabels(parts[0], LABELS), ["three", "two"]);
  assert.deepEqual(await pageLabels(parts[1], LABELS), ["four"]);
});

test("a page asked for twice appears twice", async () => {
  const [out] = await splitDoc(await open(await makePdf(LABELS)), [[0, 1, 0]]);
  assert.deepEqual(await pageLabels(out, LABELS), ["one", "two", "one"]);
});

/** Page 1 links to page 2, and both share one form field. */
async function linkedPdf() {
  return makePdf(["public", "secret"], {
    edit(doc) {
      const [first, second] = doc.getPages();
      const link = doc.context.obj({
        Type: "Annot", Subtype: "Link", Rect: [0, 0, 50, 50], Dest: [second.ref, "Fit"],
      });
      first.node.addAnnot(doc.context.register(link));
      const action = doc.context.obj({
        Type: "Annot", Subtype: "Link", Rect: [0, 60, 50, 90], A: { S: "GoTo", D: [second.ref, "Fit"] },
      });
      first.node.addAnnot(doc.context.register(action));
      first.node.set(PDFName.of("B"), doc.context.obj([second.ref]));
    },
  });
}

test("split never carries the content of pages that were not chosen", async () => {
  const [out] = await splitDoc(await open(await linkedPdf()), [[0]]);
  assert.equal(await holds(out, "public"), true);
  assert.equal(await holds(out, "secret"), false, "the linked page must not travel with the link");
  assert.equal((await reload(out)).getPageCount(), 1);
});

test("a form field shared between pages does not carry the other page", async () => {
  const bytes = await makePdf(["public", "secret"], {
    edit(doc) {
      const field = doc.getForm().createTextField("shared");
      field.setText("value");
      field.addToPage(doc.getPage(0), { x: 10, y: 10, width: 80, height: 20 });
      field.addToPage(doc.getPage(1), { x: 10, y: 10, width: 80, height: 20 });
    },
  });
  const [out] = await splitDoc(await open(bytes), [[0]]);
  assert.equal(await holds(out, "secret"), false);
});

test("splitting does not change the opened document for the next group", async () => {
  const parts = await splitDoc(await open(await linkedPdf()), [[0], [1], [0, 1]]);
  assert.equal(await holds(parts[1], "secret"), true);
  assert.deepEqual(await pageLabels(parts[2], ["public", "secret"]), ["public", "secret"]);
});

test("a link between two chosen pages still points to the copied page", async () => {
  const [out] = await splitDoc(await open(await linkedPdf()), [[0, 1]]);
  const doc = await reload(out);
  const annotation = doc.context.lookup(doc.getPage(0).node.Annots().get(0));
  assert.equal(doc.context.lookup(annotation.get(PDFName.of("Dest"))).get(0), doc.getPage(1).ref);
  const action = doc.context.lookup(doc.context.lookup(doc.getPage(0).node.Annots().get(1)).get(PDFName.of("A")));
  assert.equal(doc.context.lookup(action.get(PDFName.of("D"))).get(0), doc.getPage(1).ref);
  const pageObjects = doc.context.enumerateIndirectObjects()
    .filter(([, object]) => object.constructor === doc.getPage(0).node.constructor);
  assert.equal(pageObjects.length, 2, "no spare copy of a page stays in the file");
});

test("no producer or date is added to the output", async () => {
  const [out] = await splitDoc(await open(await makePdf(["one"])), [[0]]);
  const text = Buffer.from(out).toString("latin1");
  assert.equal(text.includes("/Producer"), false);
  assert.equal(text.includes("/ModDate"), false);
});

test("group labels", () => {
  assert.equal(groupLabel([0, 1, 2]), "1-3");
  assert.equal(groupLabel([4]), "5");
});
