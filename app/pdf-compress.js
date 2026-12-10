// Compression in two steps:
//  1. lossless: pack uncompressed streams, drop unused objects, use object streams;
//  2. optional and lossy: re-encode JPEG pictures at a lower quality or size.
// Text, fonts and drawings are never turned into pictures.
import {
  PDFArray, PDFName, PDFNumber, PDFRawStream, PDFRef, PDFStream,
} from "../vendor/pdf-lib/pdf-lib.esm.min.js";
import { LIMITS } from "./limits.js";
import { dropUnused } from "./pdf-gc.js";
import { stripExif } from "./jpeg.js";

export const PRESETS = {
  lossless: null,
  balanced: { quality: 0.72, maxSide: 2200 },
  small: { quality: 0.5, maxSide: 1400 },
};

const name = (text) => PDFName.of(text);

/** The one filter of a stream, or null when there is none or a chain of several. */
function singleFilter(context, dict) {
  const filter = context.lookup(dict.get(name("Filter")));
  if (filter instanceof PDFName) return filter;
  if (filter instanceof PDFArray && filter.size() === 1) return filter.lookup(0);
  return null;
}

/** 3 or 1 for colour spaces a browser can safely re-encode, otherwise 0. */
function colorChannels(context, dict) {
  const space = context.lookup(dict.get(name("ColorSpace")));
  if (space === name("DeviceRGB")) return 3;
  if (space === name("DeviceGray")) return 1;
  if (space instanceof PDFArray && space.lookup(0) === name("ICCBased")) {
    const profile = space.lookup(1);
    const n = profile instanceof PDFStream ? context.lookup(profile.dict.get(name("N"))) : null;
    const channels = n instanceof PDFNumber ? n.asNumber() : 0;
    return channels === 1 || channels === 3 ? channels : 0;
  }
  return 0; // CMYK, indexed, separation and the rest stay untouched
}

function isRecodableImage(context, stream, limits) {
  const dict = stream.dict;
  if (dict.get(name("Subtype")) !== name("Image")) return false;
  if (singleFilter(context, dict) !== name("DCTDecode")) return false;
  if (["Decode", "ImageMask", "Mask", "DecodeParms", "SMaskInData"].some((key) => dict.has(name(key)))) return false;
  const softMask = context.lookup(dict.get(name("SMask")));
  if (softMask instanceof PDFStream && softMask.dict.has(name("Matte"))) return false;
  const [width, height, bits] = ["Width", "Height", "BitsPerComponent"].map((key) => {
    const value = context.lookup(dict.get(name(key)));
    return value instanceof PDFNumber ? value.asNumber() : 0;
  });
  return bits === 8 && width > 0 && height > 0 && width * height <= limits.maxImagePixels && colorChannels(context, dict) > 0;
}

/** Pictures used as the transparency mask of another one. They must stay grey. */
function maskRefs(streams) {
  const refs = new Set();
  for (const [, stream] of streams) {
    for (const key of ["SMask", "Mask"]) {
      const value = stream.dict.get(name(key));
      if (value instanceof PDFRef) refs.add(value);
    }
  }
  return refs;
}

/**
 * Compress an opened document. The document is changed.
 * @param {object} doc from loadPdf
 * @param {{ preset?: keyof PRESETS, recode?: Function, original?: Uint8Array }} options
 *   recode(jpegBytes, { quality, maxSide }) resolves to { bytes, width, height } or null.
 * @returns bytes plus counts. When nothing is gained, `bytes` is the original file.
 */
export async function compressDoc(doc, { preset = "lossless", recode, original, onProgress = () => {}, limits = LIMITS } = {}) {
  const context = doc.context;
  const settings = PRESETS[preset];
  dropUnused(context);

  const streams = context.enumerateIndirectObjects().filter(([, object]) => object instanceof PDFRawStream);
  const masks = maskRefs(streams);
  const images = { found: 0, recoded: 0 };
  for (const [i, [ref, stream]] of streams.entries()) {
    await onProgress(i + 1, streams.length);
    const dict = stream.dict;
    if (dict.get(name("Subtype")) === name("Image")) {
      images.found++;
      if (!settings || !recode || masks.has(ref) || !isRecodableImage(context, stream, limits)) continue;
      const source = stripExif(stream.contents);
      const result = await recode(source, settings).catch(() => null);
      // Keep the original unless the new picture is clearly smaller.
      if (!result || result.bytes.length >= stream.contents.length * 0.95) continue;
      const next = dict.clone(context);
      next.set(name("Width"), PDFNumber.of(result.width));
      next.set(name("Height"), PDFNumber.of(result.height));
      next.set(name("Filter"), name("DCTDecode"));
      // The browser writes three channels, so a grey picture changes colour space.
      if (colorChannels(context, dict) === 1) next.set(name("ColorSpace"), name("DeviceRGB"));
      next.delete(name("Length"));
      context.assign(ref, PDFRawStream.of(next, result.bytes));
      images.recoded++;
    } else if (!dict.has(name("Filter")) && dict.get(name("Type")) !== name("Metadata") && stream.contents.length > 64) {
      const entries = {};
      for (const [key, value] of dict.entries()) {
        if (key !== name("Length")) entries[key.decodeText()] = value;
      }
      const packed = context.flateStream(stream.contents, entries);
      if (packed.getContentsSize() < stream.contents.length) context.assign(ref, packed);
    }
  }
  dropUnused(context); // old colour profiles and the like

  const bytes = await doc.save({ useObjectStreams: true, addDefaultPage: false, updateFieldAppearances: false });
  if (original && bytes.length >= original.length) {
    return { bytes: original, before: original.length, after: original.length, shrunk: false, images: { ...images, recoded: 0 } };
  }
  return { bytes, before: original?.length ?? 0, after: bytes.length, shrunk: true, images };
}
