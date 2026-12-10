// What was not chosen must not be anywhere in a split file, also not unused inside it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFDocument, PDFName, PDFString, PDFHexString } from "../vendor/pdf-lib/pdf-lib.esm.min.js";
import { loadPdf } from "../app/pdf-load.js";
import { splitDoc, mergeDocs } from "../app/pdf-pages.js";
import { usedNames } from "../app/pdf-content.js";
import { makePdf, pageContent, everything } from "./helpers.mjs";

const open = async (bytes) => (await loadPdf(bytes)).doc;
const reload = (bytes) => PDFDocument.load(bytes, { updateMetadata: false });
const name = (text) => PDFName.of(text);

/**
 * Two pages with one resource dictionary between them. Each page draws its own
 * form, font, pattern and Type 3 glyph; the second page's ones hold secrets.
 */
async function sharedResources({ inherited }) {
  return makePdf(["public", "private"], {
    edit(doc) {
      const { context } = doc;
      const [first, second] = doc.getPages();
      const resources = first.node.Resources();
      const group = () => context.obj({});
      const [xobjects, patterns, fonts, states] = [group(), group(), context.lookup(resources.get(name("Font"))), group()];
      // Merge in the second page's font names.
      for (const [key, value] of context.lookup(second.node.Resources().get(name("Font"))).entries()) fonts.set(key, value);
      const form = (text, extra = {}) =>
        context.register(context.flateStream(text, { Type: "XObject", Subtype: "Form", BBox: [0, 0, 100, 100], ...extra }));
      for (const [page, word] of [["A", "shown"], ["B", "SECRET"]]) {
        // A form that has no resources of its own and draws a nested form of the page.
        xobjects.set(name(`Nested${page}`), form(`(${word}-nested) Tj`));
        xobjects.set(name(`Form${page}`), form(`(${word}-form) Tj /Nested${page} Do`));
        // A form that lists the whole shared dictionary as its own resources.
        xobjects.set(name(`Own${page}`), form(`(${word}-own) Tj`, { Resources: resources }));
        patterns.set(name(`Pat${page}`), context.register(context.flateStream(`(${word}-pattern) Tj`, {
          PatternType: 1, PaintType: 1, TilingType: 1, BBox: [0, 0, 5, 5], XStep: 5, YStep: 5, Resources: resources,
        })));
        fonts.set(name(`Glyph${page}`), context.register(context.obj({
          Type: "Font", Subtype: "Type3", FontBBox: [0, 0, 1, 1], FontMatrix: [1, 0, 0, 1, 0, 0],
          Resources: resources, CharProcs: { a: context.register(context.flateStream(`(${word}-glyph) Tj`)) },
        })));
        states.set(name(`Mask${page}`), context.register(context.obj({
          Type: "ExtGState", SMask: { S: "Alpha", G: form(`(${word}-mask) Tj`, { Resources: resources }) },
        })));
      }
      resources.set(name("XObject"), xobjects);
      resources.set(name("Pattern"), patterns);
      resources.set(name("ExtGState"), states);
      const draw = (page, letter) => page.node.addContentStream(context.register(context.flateStream(
        `/Form${letter} Do /Own${letter} Do /Pattern cs /Pat${letter} scn BT /Glyph${letter} 9 Tf (a) Tj ET /Mask${letter} gs`,
      )));
      draw(first, "A");
      draw(second, "B");
      if (inherited) {
        doc.catalog.Pages().set(name("Resources"), context.register(resources));
        first.node.delete(name("Resources"));
        second.node.delete(name("Resources"));
      } else {
        const ref = context.register(resources);
        first.node.set(name("Resources"), ref);
        second.node.set(name("Resources"), ref);
      }
    },
  });
}

const SECRETS = ["SECRET-nested", "SECRET-form", "SECRET-own", "SECRET-pattern", "SECRET-glyph", "SECRET-mask"];
const SHOWN = SECRETS.map((s) => s.replace("SECRET", "shown"));
const text = (word) => Buffer.from(word, "latin1").toString("hex").toUpperCase();

for (const inherited of [false, true]) {
  test(`split leaves the other page's resources behind (${inherited ? "inherited" : "shared"} dictionary)`, async () => {
    const bytes = await sharedResources({ inherited });
    const before = await everything(bytes);
    for (const secret of SECRETS) assert.ok(before.includes(secret), `the sample lacks ${secret}`);
    const [out] = await splitDoc(await open(bytes), [[0]]);
    const after = await everything(out);
    for (const secret of [...SECRETS, text("private"), "FormB", "PatB", "GlyphB", "MaskB"]) {
      assert.equal(after.includes(secret), false, `${secret} leaked`);
    }
    for (const word of [...SHOWN, text("public")]) assert.ok(after.includes(word), `${word} is missing`);
  });
}

test("a split file that keeps every page is not touched", async () => {
  const [out] = await splitDoc(await open(await sharedResources({ inherited: false })), [[0, 1]]);
  const after = await everything(out);
  for (const word of [...SHOWN, ...SECRETS]) assert.ok(after.includes(word), `${word} is missing`);
});

test("an annotation picture without a subtype does not carry the shared dictionary", async () => {
  const bytes = await makePdf(["public", "private"], {
    edit(doc) {
      const { context } = doc;
      const [first] = doc.getPages();
      const shared = context.obj({ XObject: {
        Other: context.register(context.flateStream("(SECRET-annot) Tj", { Type: "XObject", Subtype: "Form", BBox: [0, 0, 9, 9] })),
      } });
      const appearance = context.register(context.flateStream("(box) Tj", { BBox: [0, 0, 9, 9], Resources: shared }));
      first.node.addAnnot(context.register(context.obj({
        Type: "Annot", Subtype: "Square", Rect: [0, 0, 9, 9], AP: { N: appearance },
      })));
    },
  });
  const [out] = await splitDoc(await open(bytes), [[0]]);
  assert.equal((await everything(out)).includes("SECRET-annot"), false);
});

test("content that cannot be read stops the split with a clear error", async () => {
  for (const content of ["(never closed Tj", "[ 1 2 Do", "BI /W 1 ID xxxx", "<zz> Tj"]) {
    const bytes = await makePdf(["one", "two"], {
      edit(doc) {
        doc.getPage(0).node.addContentStream(doc.context.register(doc.context.flateStream(content)));
      },
    });
    await assert.rejects(splitDoc(await open(bytes), [[0]]), (error) => error.code === "unseparable", content);
  }
});

test("resource names are read from real content syntax", () => {
  const use = (content) => {
    const found = usedNames(Buffer.from(content, "latin1"));
    return Object.entries(found).flatMap(([category, names]) => [...names].map((n) => `${category}:${n}`)).sort();
  };
  assert.deepEqual(use("q /Im#201 Do Q % /No Do\n(/No Do) Tj <2F> Tj"), ["XObject:Im 1"]);
  assert.deepEqual(use("BT /F1 12 Tf [(a) -3 (b)] TJ ET /GS0 gs /CS0 CS /P0 SCN /Sh0 sh"),
    ["ColorSpace:CS0", "ExtGState:GS0", "Font:F1", "Pattern:P0", "Shading:Sh0"]);
  assert.deepEqual(use("/OC /oc1 BDC EMC /Span <</MCID 0>> BDC EMC /Artifact BMC EMC"), ["Properties:oc1"]);
  assert.deepEqual(use("BI /W 2 /H 1 /CS /CS9 /BPC 8 ID ) EI Q /Im0 Do"), ["ColorSpace:CS9", "XObject:Im0"]);
  assert.deepEqual(use("BI /W 1 /H 1 /CS [/I /RGB 0 <000000>] /L 6 ID  EI ( EI /Im0 Do"),
    ["ColorSpace:I", "ColorSpace:RGB", "XObject:Im0"]);
});

/** A parent field "person" with one named child per page, as many form tools write. */
async function fieldTree() {
  return makePdf(["public", "private"], {
    edit(doc) {
      const { context } = doc;
      const [first, second] = doc.getPages();
      const parent = context.nextRef();
      const middle = context.nextRef();
      const widget = (page, field, extra) => {
        const ref = context.register(context.obj({
          Type: "Annot", Subtype: "Widget", Rect: [0, 0, 90, 20], P: page.ref, ...extra, T: PDFString.of(field),
        }));
        page.node.addAnnot(ref);
        return ref;
      };
      const shown = widget(first, "visible", { Parent: parent, FT: "Tx", V: PDFString.of("shown-value") });
      const hidden = widget(second, "hidden", {
        Parent: middle, FT: "Tx", V: PDFString.of("SECRET-child"), DV: PDFString.of("SECRET-default"),
      });
      const direct = context.obj({ T: PDFString.of("direct"), V: PDFString.of("SECRET-direct") });
      context.assign(middle, context.obj({
        T: PDFString.of("group"), Parent: parent, Kids: [hidden, direct], V: PDFHexString.fromText("SECRET-middle"),
      }));
      context.assign(parent, context.obj({
        T: PDFString.of("person"), Kids: [shown, middle], V: PDFString.of("SECRET-parent"), DV: PDFString.of("SECRET-top"),
      }));
      doc.catalog.set(name("AcroForm"), context.obj({ Fields: [parent] }));
    },
  });
}

test("split drops the values of form fields that are not on a chosen page", async () => {
  const bytes = await fieldTree();
  const middle = PDFHexString.fromText("SECRET-middle").toString().slice(1, -1);
  assert.ok((await everything(bytes)).includes(middle));
  const doc = await open(bytes);
  const [out] = await splitDoc(doc, [[0]]);
  const after = await everything(out);
  for (const secret of ["SECRET", text("SECRET"), middle, "hidden", "group"]) assert.equal(after.includes(secret), false, `${secret} leaked`);
  assert.ok(after.includes("shown-value"));
  // The opened document is as it was, so a second split still has everything.
  const [second] = await splitDoc(doc, [[1]]);
  const other = await everything(second);
  assert.ok(other.includes("SECRET-child"));
  assert.equal(other.includes("shown-value"), false);
});

test("private page data and application data are left behind", async () => {
  const bytes = await makePdf(["public", "private"], {
    edit(doc) {
      const { context } = doc;
      const [first] = doc.getPages();
      first.node.set(name("PieceInfo"), context.obj({ App: { Private: PDFString.of("SECRET-piece") } }));
      first.node.set(name("Thumb"), context.register(context.flateStream("SECRET-thumb", {})));
    },
  });
  const [split] = await splitDoc(await open(bytes), [[0]]);
  const merged = await mergeDocs([await open(bytes), await open(bytes)]);
  for (const out of [split, merged]) {
    const after = await everything(out);
    assert.equal(after.includes("SECRET"), false);
    const doc = await reload(out);
    assert.equal(doc.getPage(0).node.has(name("PieceInfo")), false);
  }
  assert.ok(pageContent(await reload(split), 0).includes(text("public")));
});
