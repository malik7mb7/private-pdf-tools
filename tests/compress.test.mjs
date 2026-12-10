import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFDocument, PDFName, PDFNumber, PDFRawStream } from "../vendor/pdf-lib/pdf-lib.esm.min.js";
import { loadPdf } from "../app/pdf-load.js";
import { compressDoc } from "../app/pdf-compress.js";
import { stripExif } from "../app/jpeg.js";
import { makePdf, pageLabels, grayJpeg } from "./helpers.mjs";

const open = async (bytes) => (await loadPdf(bytes)).doc;
const run = async (bytes, options) => compressDoc(await open(bytes), { original: bytes, ...options });

const images = async (bytes) => {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  return doc.context.enumerateIndirectObjects()
    .map(([, object]) => object)
    .filter((o) => o instanceof PDFRawStream && o.dict.get(PDFName.of("Subtype")) === PDFName.of("Image"));
};
const number = (stream, key) => stream.dict.get(PDFName.of(key)).asNumber();

/** One page with one large JPEG; `change` can alter the picture's dictionary. */
async function pictureDoc(change) {
  return makePdf(["page"], {
    async edit(doc) {
      const picture = await doc.embedJpg(grayJpeg(80, 40, 50_000));
      doc.getPage(0).drawImage(picture, { x: 0, y: 0, width: 80, height: 40 });
      await picture.embed();
      change?.(doc.context.lookup(picture.ref).dict, doc);
    },
  });
}

const smaller = async () => ({ bytes: grayJpeg(40, 20), width: 40, height: 20 });

test("a JPEG picture is replaced by the smaller one and its size is updated", async () => {
  const bytes = await pictureDoc();
  const out = await run(bytes, { preset: "balanced", recode: smaller });
  assert.equal(out.shrunk, true);
  assert.equal(out.images.recoded, 1);
  assert.ok(out.after < out.before / 2);
  const [picture] = await images(out.bytes);
  assert.equal(number(picture, "Width"), 40);
  assert.equal(number(picture, "Height"), 20);
  assert.equal(picture.dict.get(PDFName.of("ColorSpace")), PDFName.of("DeviceRGB"), "grey becomes RGB");
  assert.deepEqual(await pageLabels(out.bytes, ["page"]), ["page"]);
});

test("the preset's quality and size reach the encoder", async () => {
  const seen = [];
  const recode = async (_bytes, settings) => {
    seen.push(settings);
    return null;
  };
  await run(await pictureDoc(), { preset: "small", recode });
  assert.deepEqual(seen, [{ quality: 0.5, maxSide: 1400 }]);
});

test("lossless never touches pictures", async () => {
  const out = await run(await pictureDoc(), { preset: "lossless", recode: () => assert.fail("must not be called") });
  assert.equal(out.images.recoded, 0);
});

test("the original picture stays when the new one is not clearly smaller or fails", async () => {
  const same = async (source) => ({ bytes: source, width: 1, height: 1 });
  const broken = async () => {
    throw new Error("cannot decode");
  };
  for (const recode of [same, broken, async () => null]) {
    const out = await run(await pictureDoc(), { preset: "balanced", recode });
    assert.equal(out.images.recoded, 0);
    const [picture] = out.shrunk ? await images(out.bytes) : await images(await pictureDoc());
    assert.equal(number(picture, "Width"), 80);
  }
});

test("pictures that cannot be re-encoded safely are skipped", async () => {
  const changes = {
    cmyk: (dict) => dict.set(PDFName.of("ColorSpace"), PDFName.of("DeviceCMYK")),
    decodeArray: (dict, doc) => dict.set(PDFName.of("Decode"), doc.context.obj([1, 0])),
    colourKey: (dict, doc) => dict.set(PDFName.of("Mask"), doc.context.obj([0, 0])),
    twelveBit: (dict) => dict.set(PDFName.of("BitsPerComponent"), PDFNumber.of(12)),
    huge: (dict) => dict.set(PDFName.of("Width"), PDFNumber.of(2_000_000)),
  };
  for (const [label, change] of Object.entries(changes)) {
    const recode = () => assert.fail(`${label} must not be re-encoded`);
    const out = await run(await pictureDoc(change), { preset: "small", recode });
    assert.equal(out.images.recoded, 0, label);
  }
});

test("a picture used as a transparency mask is left grey", async () => {
  const bytes = await pictureDoc((dict, doc) => {
    const mask = doc.context.stream(grayJpeg(80, 40, 30_000), {
      Type: "XObject", Subtype: "Image", Width: 80, Height: 40,
      BitsPerComponent: 8, ColorSpace: "DeviceGray", Filter: "DCTDecode",
    });
    dict.set(PDFName.of("SMask"), doc.context.register(mask));
  });
  const sources = [];
  const recode = async (source) => {
    sources.push(source.length);
    return smaller();
  };
  const out = await run(bytes, { preset: "small", recode });
  assert.equal(sources.length, 1, "only the picture itself is encoded");
  const grey = (await images(out.bytes)).filter((p) => p.dict.get(PDFName.of("ColorSpace")) === PDFName.of("DeviceGray"));
  assert.equal(grey.length, 1);
  assert.equal(number(grey[0], "Width"), 80);
});

test("uncompressed content is packed and unused objects are dropped", async () => {
  const bytes = await makePdf(["page"], {
    useObjectStreams: false,
    edit(doc) {
      const filler = doc.context.stream("0 0 m 10 10 l S\n".repeat(4000));
      doc.getPage(0).node.addContentStream(doc.context.register(filler));
      doc.context.register(doc.context.stream("orphan ".repeat(5000)));
    },
  });
  const out = await run(bytes, { preset: "lossless" });
  assert.equal(out.shrunk, true);
  assert.ok(out.after < out.before / 10, `${out.after} of ${out.before}`);
  assert.deepEqual(await pageLabels(out.bytes, ["page"]), ["page"]);
});

test("when nothing is gained the original bytes come back", async () => {
  const first = await run(await makePdf(["page"], { useObjectStreams: false }), {});
  const second = await run(first.bytes, {});
  assert.equal(second.shrunk, false);
  assert.equal(second.bytes, first.bytes);
  assert.equal(second.after, second.before);
});

test("EXIF blocks are removed before decoding, other data stays", () => {
  const jpeg = grayJpeg(8, 8);
  const exif = [0xff, 0xe1, 0x00, 0x08, 0x45, 0x78, 0x69, 0x66, 0x00, 0x00];
  const tagged = new Uint8Array([...jpeg.subarray(0, 2), ...exif, ...jpeg.subarray(2)]);
  assert.deepEqual(stripExif(tagged), jpeg);
  assert.equal(stripExif(jpeg), jpeg);
  const notJpeg = new Uint8Array([1, 2, 3, 4]);
  assert.equal(stripExif(notJpeg), notJpeg);
});
