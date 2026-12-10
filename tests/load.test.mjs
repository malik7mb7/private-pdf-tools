import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFDocument, PDFName, PDFString } from "../vendor/pdf-lib/pdf-lib.esm.min.js";
import { loadPdf, hasDigitalSignature, hasForm } from "../app/pdf-load.js";
import { LIMITS, checkSizes } from "../app/limits.js";
import { makePdf } from "./helpers.mjs";

const rejects = (bytes, code, options) => assert.rejects(loadPdf(bytes, options), (error) => error.code === code);

test("a healthy file opens and is not marked as repaired", async () => {
  for (const useObjectStreams of [true, false]) {
    const { doc, repaired } = await loadPdf(await makePdf(["A", "B"], { useObjectStreams }));
    assert.equal(doc.getPageCount(), 2);
    assert.equal(repaired, false);
  }
});

test("empty input and other file types are named as such", async () => {
  await rejects(new Uint8Array(0), "empty");
  await rejects(new TextEncoder().encode("PK\u0003\u0004 this is a zip"), "notPdf");
});

test("an encrypted file is refused with its own message", async () => {
  const plain = await PDFDocument.load(await makePdf(["A"]), { updateMetadata: false });
  plain.encrypt({ userPassword: "test-user", ownerPassword: "test-owner" });
  await rejects(await plain.save(), "encrypted");
});

test("a file with restrictions only (empty user password) is refused too", async () => {
  const plain = await PDFDocument.load(await makePdf(["A"]), { updateMetadata: false });
  plain.encrypt({ userPassword: "", ownerPassword: "test-owner" });
  await rejects(await plain.save(), "encrypted");
});

test("damaged files are refused, not half read", async () => {
  for (const useObjectStreams of [true, false]) {
    const bytes = await makePdf(["A", "B", "C"], { useObjectStreams });
    await rejects(bytes.slice(0, bytes.length >> 1), "damaged");
  }
  await rejects(new TextEncoder().encode("%PDF-1.7\nhello world"), "damaged");
  const zeroed = (await makePdf(["A"], { useObjectStreams: false })).slice();
  zeroed.fill(0, 60, zeroed.length - 40);
  await rejects(zeroed, "damaged");
});

test("a page whose content is missing counts as damaged", async () => {
  const bytes = await makePdf(["A"], {
    edit: (doc) => doc.addPage().node.set(PDFName.of("Contents"), doc.context.nextRef()),
  });
  await rejects(bytes, "damaged");
});

test("a file with one broken extra object opens, marked as repaired", async () => {
  const bytes = await makePdf(["A"], { useObjectStreams: false });
  const text = Buffer.from(bytes).toString("latin1").replace(/\nxref\n/, "\n99 0 obj\n<< /Broken >>> ) ]\nendobj\nxref\n");
  const { doc, repaired } = await loadPdf(new Uint8Array(Buffer.from(text, "latin1")));
  assert.equal(repaired, true);
  assert.equal(doc.getPageCount(), 1);
});

test("size limits are enforced before parsing", async () => {
  await rejects(await makePdf(["A"]), "tooLarge", { limits: { ...LIMITS, maxFileBytes: 100 } });
  const limits = { maxFileBytes: 10, maxTotalBytes: 15, warnBytes: 8 };
  assert.equal(checkSizes([11], limits).error, "tooLarge");
  assert.equal(checkSizes([9, 9], limits).error, "totalTooLarge");
  assert.deepEqual(checkSizes([9], limits), { warn: true });
  assert.deepEqual(checkSizes([5], limits), { warn: false });
});

test("digital signatures and forms are detected", async () => {
  const plain = await loadPdf(await makePdf(["A"]));
  assert.equal(hasDigitalSignature(plain.doc), false);
  assert.equal(hasForm(plain.doc), false);
  const signed = await loadPdf(await makePdf(["A"], {
    edit(doc) {
      const signature = doc.context.obj({ Type: "Sig", ByteRange: [0, 1, 2, 3], Contents: PDFString.of("x") });
      doc.context.register(signature);
      doc.getForm().createTextField("name").addToPage(doc.getPage(0));
    },
  }));
  assert.equal(hasDigitalSignature(signed.doc), true);
  assert.equal(hasForm(signed.doc), true);
});
