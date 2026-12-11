// Merge and split. Both build a new document by copying pages.
//
// A copied page drags along everything it points to. Anything that belongs to a
// page that was not chosen must be cut off before or after copying, or it would
// sit, invisible, inside the new file:
//   - links, replies and actions that point to other pages (hidePages)
//   - form fields and their values shared through a field tree (hideFields)
//   - stray copies of pages or of the page tree, and annotations that no kept page
//     lists, such as a note that a reply points to (removeStrays)
//   - resource dictionaries shared between pages (pruneResources)
import { PDFDocument, PDFArray, PDFDict, PDFName, PDFNull, PDFRef } from "../vendor/pdf-lib/pdf-lib.esm.min.js";
import { ToolError } from "./errors.js";
import { dropUnused } from "./pdf-gc.js";
import { contentBudget, pruneResources } from "./pdf-resources.js";
import { LIMITS } from "./limits.js";

const SAVE = { useObjectStreams: true, addDefaultPage: false, updateFieldAppearances: false };
const name = (text) => PDFName.of(text);
/** Everything else on a page (private application data, thumbnails, threads, actions) is left behind. */
const PAGE_KEYS = new Set([
  "Type", "Parent", "MediaBox", "CropBox", "BleedBox", "TrimBox", "ArtBox", "Rotate",
  "Contents", "Resources", "Annots", "Group", "UserUnit", "Tabs", "VP", "Trans", "Dur",
].map(name));

function annotationRefs(doc, page) {
  const annots = doc.context.lookup(page.node.get(name("Annots")));
  if (!(annots instanceof PDFArray)) return [];
  return annots.asArray().filter((a) => a instanceof PDFRef);
}

/** Temporary changes to the opened document, undone after copying. */
function changes(context) {
  const undo = [];
  return {
    blank(ref) {
      const object = context.lookup(ref);
      if (object === undefined || object === PDFNull) return;
      context.assign(ref, PDFNull);
      undo.push(() => context.assign(ref, object));
    },
    remove(dict, key) {
      const value = dict.get(key);
      if (value === undefined) return;
      dict.delete(key);
      undo.push(() => dict.set(key, value));
    },
    blankSlot(array, index) {
      const value = array.get(index);
      array.set(index, PDFNull);
      undo.push(() => array.set(index, value));
    },
    restore: () => undo.reverse().forEach((step) => step()),
  };
}

/** Blank every page that is not chosen, with its annotations. */
function hidePages(doc, change, chosen, wanted) {
  doc.getPages().forEach((page, i) => {
    if (chosen.has(i)) return;
    for (const ref of [page.ref, ...annotationRefs(doc, page)]) {
      if (!wanted.has(ref)) change.blank(ref);
    }
  });
}

/** The top of every field tree: the form's own list and the parents of all widgets. */
function fieldRoots(doc) {
  const roots = new Set();
  const form = doc.context.lookup(doc.catalog.get(name("AcroForm")));
  const fields = form instanceof PDFDict ? doc.context.lookup(form.get(name("Fields"))) : undefined;
  if (fields instanceof PDFArray) fields.asArray().forEach((f) => f instanceof PDFRef && roots.add(f));
  for (const page of doc.getPages()) {
    for (const ref of annotationRefs(doc, page)) {
      let current = ref;
      const seen = new Set();
      let node = doc.context.lookup(current);
      if (!(node instanceof PDFDict) || node.get(name("Subtype")) !== name("Widget")) continue;
      while (node instanceof PDFDict && !seen.has(current)) {
        seen.add(current);
        const parent = node.get(name("Parent"));
        if (!(parent instanceof PDFRef)) break;
        current = parent;
        node = doc.context.lookup(current);
      }
      roots.add(current);
    }
  }
  return roots;
}

/**
 * Blank every part of the form that has no widget on a chosen page, and the values
 * of parent fields that no chosen widget shows.
 */
function hideFields(doc, change, roots, wanted) {
  const context = doc.context;
  const parents = [];
  const sources = new Set(); // dictionaries whose value a chosen widget shows
  const visited = new Set();

  function keep(item, ancestors) {
    const node = context.lookup(item);
    if (!(node instanceof PDFDict) || visited.has(node)) return false;
    visited.add(node);
    const chain = [node, ...ancestors];
    const kids = context.lookup(node.get(name("Kids")));
    let needed = item instanceof PDFRef && wanted.has(item);
    if (needed) {
      const source = chain.find((d) => d.has(name("V")));
      if (source) sources.add(source);
    }
    if (kids instanceof PDFArray) {
      kids.asArray().forEach((kid, i) => {
        if (keep(kid, chain)) needed = true;
        else if (!(kid instanceof PDFRef)) change.blankSlot(kids, i);
      });
      if (needed) parents.push(node);
    }
    if (!needed && item instanceof PDFRef) change.blank(item);
    return needed;
  }

  for (const root of roots) keep(root, []);
  for (const node of parents) {
    if (sources.has(node)) continue;
    for (const key of ["V", "DV", "RV", "I"]) change.remove(node, name(key));
  }
}

const annotationsOf = (doc, node) => {
  const annots = doc.context.lookup(node.get(name("Annots")));
  if (!(annots instanceof PDFArray)) return [];
  return annots.asArray().map((a) => doc.context.lookup(a)).map((a) => (a instanceof PDFDict ? a : null));
};

/** The destination array of a link: its own /Dest or the /D of a "go to" action. */
function destination(doc, annotation) {
  let dest = doc.context.lookup(annotation.get(name("Dest")));
  if (dest === undefined) {
    const action = doc.context.lookup(annotation.get(name("A")));
    if (action instanceof PDFDict && action.get(name("S")) === name("GoTo")) {
      dest = doc.context.lookup(action.get(name("D")));
    }
  }
  return dest instanceof PDFArray && dest.size() ? dest : null;
}

/**
 * The copier makes a second copy of a page that a link points to. Point the links
 * between chosen pages at the pages that are really in the new document.
 */
function relink(target, source, copies) {
  const pages = source.getPages();
  const copyOf = new Map();
  for (const [index, page] of copies) {
    if (!copyOf.has(pages[index].ref)) copyOf.set(pages[index].ref, page.ref);
  }
  for (const [index, page] of copies) {
    const before = annotationsOf(source, pages[index].node);
    const after = annotationsOf(target, page.node);
    before.forEach((annotation, i) => {
      if (!annotation || !after[i]) return;
      if (after[i].has(name("P"))) after[i].set(name("P"), page.ref);
      const wanted = destination(source, annotation);
      const link = wanted && copyOf.get(wanted.get(0));
      if (link) destination(target, after[i])?.set(0, link);
    });
  }
}

async function appendPages(target, source, indexes) {
  const pages = source.getPages();
  const chosen = new Set(indexes);
  const wanted = new Set();
  for (const i of chosen) {
    wanted.add(pages[i].ref);
    for (const ref of annotationRefs(source, pages[i])) wanted.add(ref);
  }
  const roots = fieldRoots(source); // before anything is blanked
  const change = changes(source.context);
  const copies = []; // [source page index, page in the new document]
  try {
    hidePages(source, change, chosen, wanted);
    hideFields(source, change, roots, wanted);
    // One call per run of different pages: a page listed twice must become two pages.
    let run = [];
    const flush = async () => {
      const added = await target.copyPages(source, run);
      added.forEach((page, i) => copies.push([run[i], target.addPage(page)]));
      run = [];
    };
    for (const index of indexes) {
      if (run.includes(index)) await flush();
      run.push(index);
    }
    await flush();
    relink(target, source, copies);
  } finally {
    change.restore();
  }
}

/** True for the dictionary of an annotation: it has a subtype and a rectangle. */
const isAnnotation = (object) => object.get(name("Subtype")) instanceof PDFName && object.has(name("Rect"));

/**
 * Blank copies of pages, page tree nodes or catalogs that are not the document's own,
 * and annotations that no page of the document lists. Such an annotation is not shown,
 * but it was copied because something on a kept page points to it (a reply, a popup,
 * an action), and it can belong to a page that was not chosen.
 */
function removeStrays(doc) {
  const pages = doc.getPages();
  const own = new Set([doc.catalog, doc.catalog.Pages(), ...pages.map((p) => p.node)]);
  const shown = new Set(pages.flatMap((page) => annotationsOf(doc, page.node)));
  const types = new Set([name("Page"), name("Pages"), name("Catalog")]);
  for (const [ref, object] of doc.context.enumerateIndirectObjects()) {
    if (!(object instanceof PDFDict) || own.has(object)) continue;
    if (types.has(object.get(name("Type"))) || (isAnnotation(object) && !shown.has(object))) doc.context.assign(ref, PDFNull);
  }
}

/** Copied objects are written first, so that unwanted ones can be removed. */
async function save(doc, { prune, budget }) {
  await doc.flush();
  for (const { node } of doc.getPages()) {
    for (const key of node.keys()) if (!PAGE_KEYS.has(key)) node.delete(key);
  }
  removeStrays(doc);
  if (prune) {
    dropUnused(doc.context); // what nothing uses is not read
    try {
      pruneResources(doc, budget);
    } catch (error) {
      // Out of memory and content that is too large have their own messages.
      if (error instanceof RangeError || error instanceof ToolError) throw error;
      throw new ToolError("unseparable");
    }
  }
  dropUnused(doc.context);
  return doc.save(SAVE);
}

/** Join whole documents (as returned by loadPdf) in the given order. */
export async function mergeDocs(docs) {
  if (docs.length < 2) throw new ToolError("needTwo");
  const out = await PDFDocument.create({ updateMetadata: false });
  for (const doc of docs) await appendPages(out, doc, doc.getPageIndices());
  return save(out, { prune: false });
}

/** One new document for every group of page indexes. */
export async function splitDoc(doc, groups, onProgress = () => {}, { limits = LIMITS } = {}) {
  const files = [];
  const budget = contentBudget(limits); // shared, so that many files cannot read a bomb again and again
  for (const [i, indexes] of groups.entries()) {
    const out = await PDFDocument.create({ updateMetadata: false });
    await appendPages(out, doc, indexes);
    // When every page is kept there is nothing that must not travel.
    files.push(await save(out, { prune: new Set(indexes).size < doc.getPageCount(), budget }));
    await onProgress(i + 1, groups.length);
  }
  return files;
}

/** A short label for a group of zero-based pages, used in file names: "1-3". */
export function groupLabel(indexes) {
  const first = indexes[0] + 1;
  const last = indexes.at(-1) + 1;
  return first === last ? String(first) : `${first}-${last}`;
}
