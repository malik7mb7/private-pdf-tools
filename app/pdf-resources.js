// Pages often share one resource dictionary that lists the pictures, forms and
// fonts of all of them. A copied page would then carry what other pages show.
// Here every kept page gets its own dictionary with only what its content uses.
import {
  PDFArray, PDFDict, PDFName, PDFRawStream, PDFStream, decodePDFRawStream,
} from "../vendor/pdf-lib/pdf-lib.esm.min.js";
import { CATEGORIES, emptyUse, usedNames } from "./pdf-content.js";

const name = (text) => PDFName.of(text);
const IMPLICIT_COLOR_SPACES = ["DefaultGray", "DefaultRGB", "DefaultCMYK"];

function decode(context, stream) {
  if (!(stream instanceof PDFRawStream)) {
    if (stream instanceof PDFStream && stream.getUnencodedContents) return stream.getUnencodedContents();
    throw new Error("not a content stream");
  }
  const params = context.lookup(stream.dict.get(name("DecodeParms")));
  const list = params instanceof PDFArray ? params.asArray().map((p) => context.lookup(p)) : [params];
  for (const item of list) {
    const predictor = item instanceof PDFDict ? context.lookup(item.get(name("Predictor"))) : undefined;
    if (predictor && predictor.asNumber() > 1) throw new Error("predictor");
  }
  return decodePDFRawStream(stream).decode();
}

/** The entry of a resource dictionary, followed through references. */
function entry(context, resources, category, key) {
  const group = context.lookup(resources?.get(name(category)));
  if (!(group instanceof PDFDict)) return undefined;
  const found = group.entries().find(([k]) => k.decodeText() === key);
  return found && context.lookup(found[1]);
}

function trimmed(context, resources, use) {
  const out = context.obj({});
  if (!(resources instanceof PDFDict)) return out;
  const procSet = resources.get(name("ProcSet"));
  if (procSet) out.set(name("ProcSet"), procSet);
  for (const category of CATEGORIES) {
    const group = context.lookup(resources.get(name(category)));
    if (!(group instanceof PDFDict)) continue;
    const kept = context.obj({});
    for (const [key, value] of group.entries()) {
      const text = key.decodeText();
      if (use[category].has(text) || (category === "ColorSpace" && IMPLICIT_COLOR_SPACES.includes(text))) kept.set(key, value);
    }
    if (kept.keys().length) out.set(name(category), kept);
  }
  return out;
}

function pruner(context) {
  const done = new Set(); // objects that already have their own trimmed resources

  /** Give `owner` (a form, pattern or Type 3 font) trimmed resources of its own. */
  function isolate(owner, streams) {
    if (done.has(owner)) return;
    done.add(owner);
    const own = context.lookup(owner.get(name("Resources")));
    const use = emptyUse();
    const seen = new Set();
    for (const stream of streams) collect(decode(context, stream), own, use, seen);
    owner.set(name("Resources"), trimmed(context, own, use));
  }

  /** Follow one resource that is used. Without own resources it draws from `parent`. */
  function visit(object, parent, use, seen, appearance = false) {
    if (object instanceof PDFStream) {
      const dict = object.dict;
      dict.delete(name("PieceInfo"));
      const isForm = appearance || dict.get(name("Subtype")) === name("Form") || context.lookup(dict.get(name("PatternType")))?.toString() === "1";
      if (!isForm) return;
      if (dict.has(name("Resources"))) isolate(dict, [object]);
      else if (!seen.has(object)) {
        seen.add(object);
        collect(decode(context, object), parent, use, seen);
      }
    } else if (object instanceof PDFDict) {
      if (object.get(name("Subtype")) === name("Type3")) {
        const procs = context.lookup(object.get(name("CharProcs")));
        const streams = procs instanceof PDFDict ? procs.values().map((v) => context.lookup(v)) : [];
        if (object.has(name("Resources"))) isolate(object, streams);
        else if (!seen.has(object)) {
          seen.add(object);
          for (const stream of streams) collect(decode(context, stream), parent, use, seen);
        }
        return;
      }
      // A shading pattern can carry a graphics state of its own.
      const state = context.lookup(object.get(name("ExtGState")));
      if (state instanceof PDFDict) visit(state, parent, use, seen);
      // A graphics state can hold a soft mask group or a font.
      const mask = context.lookup(object.get(name("SMask")));
      if (mask instanceof PDFDict) visit(context.lookup(mask.get(name("G"))), parent, use, seen);
      const font = context.lookup(object.get(name("Font")));
      if (font instanceof PDFArray) visit(context.lookup(font.get(0)), parent, use, seen);
    }
  }

  function collect(bytes, resources, use, seen) {
    const found = usedNames(bytes);
    for (const category of CATEGORIES) {
      for (const key of found[category]) {
        use[category].add(key);
        visit(entry(context, resources, category, key), resources, use, seen);
      }
    }
  }

  return function page(node) {
    const resources = context.lookup(node.get(name("Resources")));
    const use = emptyUse();
    const seen = new Set();
    const contents = context.lookup(node.get(name("Contents")));
    if (contents !== undefined) {
      const streams = contents instanceof PDFArray ? contents.asArray().map((s) => context.lookup(s)) : [contents];
      const parts = streams.map((stream) => decode(context, stream));
      const joined = new Uint8Array(parts.reduce((n, part) => n + part.length + 1, 0));
      let offset = 0;
      for (const part of parts) {
        joined.set(part, offset);
        joined[offset + part.length] = 10;
        offset += part.length + 1;
      }
      collect(joined, resources, use, seen);
    }
    // Annotation pictures are small forms and may use the same shared dictionary.
    const annots = context.lookup(node.get(name("Annots")));
    for (const ref of annots instanceof PDFArray ? annots.asArray() : []) {
      const annotation = context.lookup(ref);
      const appearance = annotation instanceof PDFDict ? context.lookup(annotation.get(name("AP"))) : undefined;
      if (!(appearance instanceof PDFDict)) continue;
      for (const value of appearance.values()) {
        const state = context.lookup(value);
        const streams = state instanceof PDFStream ? [state] : state instanceof PDFDict ? state.values().map((v) => context.lookup(v)) : [];
        for (const stream of streams) visit(stream, resources, use, seen, true);
      }
    }
    node.set(name("Resources"), trimmed(context, resources, use));
  };
}

/** Trim the resources of every page. Throws when a content stream cannot be read. */
export function pruneResources(doc) {
  const page = pruner(doc.context);
  for (const { node } of doc.getPages()) page(node);
}
