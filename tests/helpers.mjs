// Sample files are made here, in code, so the repository holds no sample documents.
import { deflateSync } from "node:zlib";
import {
  PDFDocument, PDFArray, PDFName, PDFRawStream, PDFStream, StandardFonts, decodePDFRawStream,
} from "../vendor/pdf-lib/pdf-lib.esm.min.js";
import { crc32 } from "../app/zip.js";

/** A document with one page per label; the label is the text on that page. */
export async function makePdf(labels, { size = [300, 400], useObjectStreams = true, edit } = {}) {
  const doc = await PDFDocument.create({ updateMetadata: false });
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const label of labels) doc.addPage(size).drawText(label, { x: 20, y: 200, font, size: 14 });
  await edit?.(doc);
  return doc.save({ useObjectStreams });
}

const hex = (text) => Buffer.from(text, "latin1").toString("hex").toUpperCase();

function streamText(stream) {
  const bytes = stream instanceof PDFRawStream ? decodePDFRawStream(stream).decode() : stream.getUnencodedContents();
  return Buffer.from(bytes).toString("latin1");
}

/** The text of every stream in a file, to check what it does and does not hold. */
export async function allStreams(bytes) {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  return doc.context.enumerateIndirectObjects()
    .filter(([, object]) => object instanceof PDFStream)
    .map(([, object]) => {
      try {
        return streamText(object);
      } catch {
        return "";
      }
    })
    .join("\n");
}

export const holds = async (bytes, label) => (await allStreams(bytes)).includes(`<${hex(label)}>`);

/** The decoded content of one page. */
export function pageContent(doc, index) {
  const contents = doc.context.lookup(doc.getPage(index).node.get(PDFName.of("Contents")));
  const list = contents instanceof PDFArray ? contents.asArray().map((ref) => doc.context.lookup(ref)) : [contents];
  return list.map(streamText).join("\n");
}

/** Which of the labels appear on each page, in page order. */
export async function pageLabels(bytes, labels) {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  return doc.getPageIndices().map((i) => labels.filter((l) => pageContent(doc, i).includes(`<${hex(l)}>`)).join("+"));
}

/** A plain grey JPEG of any size, padded with a comment block so it can be "large". */
export function grayJpeg(width, height, padding = 0) {
  const segment = (marker, body) => Buffer.from([0xff, marker, (body.length + 2) >> 8, (body.length + 2) & 0xff, ...body]);
  const oneCode = [1, ...Array(15).fill(0), 0]; // a single one-bit code for the value 0
  const blocks = Math.ceil(width / 8) * Math.ceil(height / 8);
  const bits = blocks * 2; // each block: DC difference 0, then end of block
  const scan = Buffer.alloc(Math.ceil(bits / 8), 0);
  if (bits % 8) scan[scan.length - 1] = 0xff >> (bits % 8);
  const parts = [
    Buffer.from([0xff, 0xd8]),
    segment(0xdb, [0, ...Array(64).fill(1)]),
    segment(0xc0, [8, height >> 8, height & 0xff, width >> 8, width & 0xff, 1, 1, 0x11, 0]),
    segment(0xc4, [0x00, ...oneCode]),
    segment(0xc4, [0x10, ...oneCode]),
  ];
  for (let left = padding; left > 0; left -= 60000) parts.push(segment(0xfe, Array(Math.min(left, 60000)).fill(65)));
  parts.push(segment(0xda, [1, 1, 0x00, 0, 63, 0]), scan, Buffer.from([0xff, 0xd9]));
  return new Uint8Array(Buffer.concat(parts));
}

/** An opaque RGBA PNG of one colour. */
export function png(width, height) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 6, 0, 0, 0], 8);
  const rows = Buffer.alloc((width * 4 + 1) * height, 255);
  for (let y = 0; y < height; y++) rows[y * (width * 4 + 1)] = 0;
  return new Uint8Array(Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", header), chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0)),
  ]));
}

/** Everything a file holds as text: every object, with every stream decompressed. */
export async function everything(bytes) {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const parts = [Buffer.from(bytes).toString("latin1")];
  for (const [ref, object] of doc.context.enumerateIndirectObjects()) {
    parts.push(ref.toString(), object instanceof PDFStream ? object.dict.toString() : object.toString());
    if (object instanceof PDFStream) parts.push(streamText(object));
  }
  return parts.join("\n");
}
