import { PDFDocument, PDFDict, PDFArray, PDFName, PDFBool, EncryptedPDFError } from "../vendor/pdf-lib/pdf-lib.esm.min.js";
import { ToolError } from "./errors.js";
import { LIMITS } from "./limits.js";

const OPTIONS = { updateMetadata: false };
const MB = 1024 * 1024;

const hasHeader = (bytes) => new TextDecoder("latin1").decode(bytes.subarray(0, 1024)).includes("%PDF-");

/** Walk the page tree and make sure every page and its content really exist. */
function checkPages(doc) {
  const pages = doc.getPages();
  const declared = doc.context.lookup(doc.catalog.Pages().get(PDFName.of("Count")));
  if (!pages.length || (declared && Number(declared.toString()) !== pages.length)) throw new Error("page tree");
  for (const page of pages) {
    const raw = page.node.get(PDFName.of("Contents"));
    if (raw === undefined) continue; // an empty page is allowed
    const contents = doc.context.lookup(raw);
    if (!contents) throw new Error("missing content");
    if (contents instanceof PDFArray) {
      for (let i = 0; i < contents.size(); i++) {
        if (!contents.lookup(i)) throw new Error("missing content");
      }
    }
  }
}

async function parse(bytes, strict) {
  const doc = await PDFDocument.load(bytes, { ...OPTIONS, throwOnInvalidObject: strict });
  checkPages(doc);
  return doc;
}

/** The library logs parser notes to the console; keep them out of the page. */
async function quietly(task) {
  const { warn, log } = console;
  console.warn = console.log = () => {};
  try {
    return await task();
  } finally {
    Object.assign(console, { warn, log });
  }
}

/**
 * Open a PDF or throw a ToolError that says why.
 * `repaired` is true when the file was only readable after skipping broken parts.
 */
export async function loadPdf(bytes, { name = "", limits = LIMITS } = {}) {
  if (!bytes.length) throw new ToolError("empty", { name });
  if (bytes.length > limits.maxFileBytes) throw new ToolError("tooLarge", { name, max: limits.maxFileBytes / MB });
  if (!hasHeader(bytes)) throw new ToolError("notPdf", { name });
  return quietly(async () => {
    let first;
    for (const strict of [true, false]) {
      try {
        return { doc: await parse(bytes, strict), repaired: !strict };
      } catch (error) {
        if (error instanceof EncryptedPDFError) throw new ToolError("encrypted", { name });
        if (error instanceof RangeError && /memory|allocation|length/i.test(error.message)) throw new ToolError("memory", { name });
        first ??= error;
      }
    }
    // A broken file can still be an encrypted one; say so, because that is what the user can fix.
    if (/\/Encrypt\b/.test(new TextDecoder("latin1").decode(bytes.subarray(-2048)))) throw new ToolError("encrypted", { name });
    throw new ToolError("damaged", { name });
  });
}

/** True when the document holds a digital (cryptographic) signature. */
export function hasDigitalSignature(doc) {
  return doc.context.enumerateIndirectObjects().some(([, object]) =>
    object instanceof PDFDict && object.has(PDFName.of("ByteRange")) && object.has(PDFName.of("Contents")));
}

export const hasForm = (doc) => doc.catalog.has(PDFName.of("AcroForm"));

export const hasOutline = (doc) => doc.catalog.has(PDFName.of("Outlines"));

/** Layers that can be hidden. Merge and split show all of them. */
export const hasLayers = (doc) => doc.catalog.has(PDFName.of("OCProperties"));

/**
 * True when merging or splitting can make filled form values vanish: a value is
 * only drawn by the viewer (NeedAppearances) or its widget has no picture.
 */
export function losesFormValues(doc) {
  const { context } = doc;
  const form = context.lookup(doc.catalog.get(PDFName.of("AcroForm")));
  if (!(form instanceof PDFDict)) return false;
  const drawnByViewer = context.lookup(form.get(PDFName.of("NeedAppearances"))) === PDFBool.True;
  const filled = (node) => {
    for (let depth = 0; node instanceof PDFDict && depth < 32; depth++) {
      const value = context.lookup(node.get(PDFName.of("V")));
      if (value !== undefined) return !["/Off", "()", "<>", "<FEFF>", "null"].includes(value.toString());
      node = context.lookup(node.get(PDFName.of("Parent")));
    }
    return false;
  };
  return doc.getPages().some((page) => {
    const annots = context.lookup(page.node.get(PDFName.of("Annots")));
    return annots instanceof PDFArray && annots.asArray().some((ref) => {
      const widget = context.lookup(ref);
      return widget instanceof PDFDict && widget.get(PDFName.of("Subtype")) === PDFName.of("Widget")
        && filled(widget) && (drawnByViewer || !widget.has(PDFName.of("AP")));
    });
  });
}
