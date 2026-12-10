import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFDocument, PDFArray, PDFName, PDFString, PDFBool } from "../vendor/pdf-lib/pdf-lib.esm.min.js";
import { loadPdf, hasLayers, losesFormValues } from "../app/pdf-load.js";
import { stampSignature } from "../app/pdf-sign.js";
import { openPreview } from "../app/preview.js";
import { liveText, fileFacts } from "../app/live.js";
import { zipFits, zipParts } from "../app/zip.js";
import { makePdf, pageContent, png } from "./helpers.mjs";

const open = async (bytes) => (await loadPdf(bytes)).doc;
const reload = (bytes) => PDFDocument.load(bytes, { updateMetadata: false });
const name = (text) => PDFName.of(text);
const place = { x: 0, y: 0, width: 0.5 }; // top left of a 300 x 400 page

const annots = (doc, index) => {
  const list = doc.context.lookup(doc.getPage(index).node.get(name("Annots")));
  return list ? list.asArray().map((ref) => doc.context.lookup(ref)) : [];
};

test("a signature over a form field or note is placed above it", async () => {
  const bytes = await makePdf(["page"], {
    edit(doc) {
      const box = doc.context.obj({ Type: "Annot", Subtype: "Square", Rect: [10, 350, 200, 390] });
      doc.getPage(0).node.addAnnot(doc.context.register(box));
    },
  });
  const out = await reload(await stampSignature(await open(bytes), { pageIndex: 0, place, png: png(100, 50) }));
  const list = annots(out, 0);
  assert.equal(list.length, 2);
  const stamp = list.at(-1);
  assert.equal(stamp.get(name("Subtype")), name("Stamp"));
  assert.equal(stamp.get(name("Rect")).toString(), "[ 0 325 150 400 ]");
  const appearance = out.context.lookup(out.context.lookup(stamp.get(name("AP"))).get(name("N")));
  assert.ok(appearance.dict.lookup(name("Resources")).lookup(name("XObject")).has(name("Signature")));
  assert.equal(pageContent(out, 0).includes(" Do"), false);
});

test("away from annotations, and over plain links, the signature is part of the page", async () => {
  const bytes = await makePdf(["page"], {
    edit(doc) {
      for (const [subtype, rect] of [["Square", [10, 10, 40, 40]], ["Link", [0, 300, 300, 400]]]) {
        doc.getPage(0).node.addAnnot(doc.context.register(doc.context.obj({ Type: "Annot", Subtype: subtype, Rect: rect })));
      }
    },
  });
  const out = await reload(await stampSignature(await open(bytes), { pageIndex: 0, place, png: png(100, 50) }));
  assert.equal(annots(out, 0).length, 2);
  assert.ok(pageContent(out, 0).includes(" Do"));
});

test("pages that share their content list, resources or annotations stay apart", async () => {
  const bytes = await makePdf(["one", "two"], {
    edit(doc) {
      const { context } = doc;
      const [first, second] = doc.getPages();
      first.node.normalize();
      const contents = context.register(context.lookup(first.node.get(name("Contents"))));
      const resources = context.register(first.node.Resources());
      const list = context.register(context.obj([]));
      for (const page of [first, second]) {
        page.node.set(name("Contents"), contents);
        page.node.set(name("Resources"), resources);
        page.node.set(name("Annots"), list);
      }
    },
  });
  const original = await reload(bytes);
  const out = await reload(await stampSignature(await open(bytes), { pageIndex: 0, place, png: png(20, 10) }));
  assert.ok(pageContent(out, 0).includes(" Do"));
  assert.equal(pageContent(out, 1), pageContent(original, 1));
  const other = out.getPage(1).node.Resources().lookup(name("XObject"));
  assert.equal(other?.keys().length ?? 0, 0); // the picture is not listed for page two
  assert.ok(out.context.lookup(out.getPage(1).node.get(name("Contents"))) instanceof PDFArray);
});

/** A stand-in for pdf.js whose page loads and drawings finish when the test says so. */
function slowLibrary() {
  const pages = [];
  const drawings = [];
  const later = (list, value) => new Promise((resolve) => list.push(() => resolve(value)));
  const library = {
    getDocument: () => ({
      promise: Promise.resolve({
        getPage: (number) => later(pages, {
          getViewport: ({ scale }) => ({ width: 100 * scale, height: 100 * scale }),
          render: () => ({ cancel() {}, promise: later(drawings, number) }),
        }),
      }),
      destroy() {},
    }),
  };
  return { library, pages, drawings };
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

test("the preview shows the page asked for last, whatever finishes last", async () => {
  const { library, pages, drawings } = slowLibrary();
  const shown = [];
  const canvas = { style: {}, getContext: () => ({ drawImage: (buffer) => shown.push(buffer.id) }) };
  let made = 0;
  const preview = await openPreview(new Uint8Array(1), {
    load: async () => library,
    createCanvas: () => ({ id: ++made }),
  });
  // The older page arrives after the newer one.
  const first = preview.render(1, canvas, 500);
  const second = preview.render(2, canvas, 500);
  pages[1]();
  await tick();
  pages[0]();
  await tick();
  drawings.forEach((finish) => finish());
  assert.deepEqual(await Promise.all([first, second]), [false, true]);
  assert.equal(shown.length, 1);
  // The older drawing finishes after a newer call started.
  const third = preview.render(3, canvas, 500);
  await tick();
  pages[2]();
  await tick();
  const fourth = preview.render(4, canvas, 500);
  drawings.at(-1)();
  assert.equal(await third, false);
  await tick();
  pages[3]();
  await tick();
  drawings.at(-1)();
  assert.equal(await fourth, true);
  assert.equal(shown.length, 2);
});

test("layers are noticed, so merge and split can warn", async () => {
  assert.equal(hasLayers(await open(await makePdf(["one"]))), false);
  const bytes = await makePdf(["one"], {
    edit: (doc) => doc.catalog.set(name("OCProperties"), doc.context.obj({ OCGs: [], D: {} })),
  });
  assert.equal(hasLayers(await open(bytes)), true);
});

test("form values that would vanish after merge or split are noticed", async () => {
  const form = ({ needAppearances, appearance, value }) => makePdf(["one"], {
    edit(doc) {
      const { context } = doc;
      const widget = context.obj({ Type: "Annot", Subtype: "Widget", FT: "Tx", Rect: [0, 0, 90, 20], T: PDFString.of("a") });
      if (value) widget.set(name("V"), PDFString.of(value));
      if (appearance) widget.set(name("AP"), context.obj({ N: context.register(context.flateStream("", {})) }));
      const ref = context.register(widget);
      doc.getPage(0).node.addAnnot(ref);
      const acroForm = context.obj({ Fields: [ref] });
      if (needAppearances) acroForm.set(name("NeedAppearances"), PDFBool.True);
      doc.catalog.set(name("AcroForm"), acroForm);
    },
  });
  const lost = async (options) => losesFormValues(await open(await form(options)));
  assert.equal(await lost({ needAppearances: true, appearance: true, value: "typed" }), true);
  assert.equal(await lost({ needAppearances: false, appearance: false, value: "typed" }), true);
  assert.equal(await lost({ needAppearances: false, appearance: true, value: "typed" }), false);
  assert.equal(await lost({ needAppearances: true, appearance: false, value: "" }), false);
});

test("a page count stored as a separate object is accepted", async () => {
  const bytes = await makePdf(["one", "two"], {
    useObjectStreams: false,
    edit(doc) {
      const pages = doc.catalog.Pages();
      pages.set(name("Count"), doc.context.register(doc.context.obj(2)));
    },
  });
  assert.match(Buffer.from(bytes).toString("latin1"), /\/Count \d+ 0 R/);
  assert.equal((await loadPdf(bytes)).doc.getPageCount(), 2);
});

test("text for elements that left the page is forgotten", () => {
  const live = liveText();
  const node = () => ({ isConnected: true, textContent: "" });
  const [kept, removed, cleared] = [node(), node(), node()];
  let language = "en";
  for (const n of [kept, removed, cleared]) live.say(n, () => language);
  removed.isConnected = false;
  live.forget(cleared);
  live.prune();
  assert.equal(live.size, 1);
  language = "ar";
  live.refresh();
  assert.deepEqual([kept.textContent, removed.textContent, cleared.textContent], ["ar", "en", ""]);
  const facts = fileFacts({ name: "a.pdf", pages: 2, bytes: new Uint8Array(9) });
  assert.deepEqual(facts, { name: "a.pdf", size: 9, pages: 2 });
});

test("a ZIP that would pass the format's limits is not written", () => {
  const huge = { name: "a.pdf", bytes: { length: 2 ** 31 } };
  assert.equal(zipFits([huge]), true);
  assert.equal(zipFits([huge, huge]), false);
  assert.equal(zipFits(Array(70000).fill({ name: "a", bytes: { length: 1 } })), false);
  assert.throws(() => zipParts([huge, huge]), RangeError);
});
