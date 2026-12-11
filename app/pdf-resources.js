// Pages often share one resource dictionary that lists the pictures, forms and
// fonts of all of them. A copied page would then carry what other pages show.
// Here every kept page gets its own dictionary with only what its content uses.
import {
  PDFArray, PDFDict, PDFName, PDFRawStream, PDFStream, decodePDFRawStream,
} from "../vendor/pdf-lib/pdf-lib.esm.min.js";
import { CATEGORIES, emptyUse, usedNames } from "./pdf-content.js";
import { ToolError } from "./errors.js";
import { LIMITS } from "./limits.js";

const name = (text) => PDFName.of(text);
const IMPLICIT_COLOR_SPACES = ["DefaultGray", "DefaultRGB", "DefaultCMYK"];

const MB = 1024 * 1024;

/**
 * How much unpacked content one split may read. A few hundred bytes of packed data
 * can unpack to gigabytes, which would freeze the tab or use up its memory.
 */
export function contentBudget(limits = LIMITS) {
  let left = limits.maxContentTotalBytes;
  const tooLarge = () => new ToolError("contentTooLarge", { max: limits.maxContentBytes / MB });
  const check = (length) => {
    if (length > limits.maxContentBytes) throw tooLarge();
  };
  return {
    /** Throw when one piece of content (a stream, or a page's streams together) is too large. */
    check,
    /** Count `length` bytes against the budget, or throw. */
    take(length) {
      check(length);
      left -= length;
      if (left < 0) throw new ToolError("contentTooLarge", { max: limits.maxContentTotalBytes / MB });
    },
    /** Unpack at most one byte more than allowed, so that a bomb is never unpacked whole. */
    read: (stream) => stream.getBytes(limits.maxContentBytes + 1),
  };
}

function decode(context, stream, budget) {
  if (!(stream instanceof PDFRawStream)) {
    if (stream instanceof PDFStream && stream.getUnencodedContents) {
      const bytes = stream.getUnencodedContents();
      budget.take(bytes.length);
      return bytes;
    }
    throw new Error("not a content stream");
  }
  const params = context.lookup(stream.dict.get(name("DecodeParms")));
  const list = params instanceof PDFArray ? params.asArray().map((p) => context.lookup(p)) : [params];
  for (const item of list) {
    const predictor = item instanceof PDFDict ? context.lookup(item.get(name("Predictor"))) : undefined;
    if (predictor && predictor.asNumber() > 1) throw new Error("predictor");
  }
  const bytes = budget.read(decodePDFRawStream(stream));
  budget.take(bytes.length);
  return bytes;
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

function pruner(context, budget) {
  const done = new Set(); // objects that already have their own trimmed resources

  /** Give `owner` (a form, pattern or Type 3 font) trimmed resources of its own. */
  function isolate(owner, streams) {
    if (done.has(owner)) return;
    done.add(owner);
    const own = context.lookup(owner.get(name("Resources")));
    const use = emptyUse();
    const seen = new Set();
    for (const stream of streams) collect(decode(context, stream, budget), own, use, seen);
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
        collect(decode(context, object, budget), parent, use, seen);
      }
    } else if (object instanceof PDFDict) {
      if (object.get(name("Subtype")) === name("Type3")) {
        const procs = context.lookup(object.get(name("CharProcs")));
        const streams = procs instanceof PDFDict ? procs.values().map((v) => context.lookup(v)) : [];
        if (object.has(name("Resources"))) isolate(object, streams);
        else if (!seen.has(object)) {
          seen.add(object);
          for (const stream of streams) collect(decode(context, stream, budget), parent, use, seen);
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

  /**
   * Streams and Type 3 fonts with resources of their own that no page reached, such as
   * the icon of a push button (/MK), can still list a dictionary shared with other pages.
   */
  function rest() {
    for (const [, object] of context.enumerateIndirectObjects()) {
      if (object instanceof PDFStream && object.dict.has(name("Resources"))) isolate(object.dict, [object]);
      else if (object instanceof PDFDict && object.get(name("Subtype")) === name("Type3") && object.has(name("Resources"))) {
        const procs = context.lookup(object.get(name("CharProcs")));
        isolate(object, procs instanceof PDFDict ? procs.values().map((v) => context.lookup(v)) : []);
      }
    }
  }

  function page(node) {
    const resources = context.lookup(node.get(name("Resources")));
    const use = emptyUse();
    const seen = new Set();
    const contents = context.lookup(node.get(name("Contents")));
    if (contents !== undefined) {
      const streams = contents instanceof PDFArray ? contents.asArray().map((s) => context.lookup(s)) : [contents];
      const parts = streams.map((stream) => decode(context, stream, budget));
      const length = parts.reduce((n, part) => n + part.length + 1, 0);
      budget.check(length);
      const joined = new Uint8Array(length);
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
  }

  return { page, rest };
}

/**
 * Trim the resources of every page, and of every other object that has its own.
 * Throws when a content stream cannot be read, or a ToolError when it is too large.
 */
export function pruneResources(doc, budget = contentBudget()) {
  const { page, rest } = pruner(doc.context, budget);
  for (const { node } of doc.getPages()) page(node);
  rest();
}
