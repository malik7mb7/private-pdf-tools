import { PDFArray, PDFDict, PDFRef, PDFStream } from "../vendor/pdf-lib/pdf-lib.esm.min.js";

/** Delete objects that nothing in the document points to any more. */
export function dropUnused(context) {
  const used = new Set();
  const queue = [context.trailerInfo.Root, context.trailerInfo.Info, context.trailerInfo.ID];
  while (queue.length) {
    const item = queue.pop();
    if (item instanceof PDFRef) {
      if (used.has(item)) continue;
      used.add(item);
      queue.push(context.lookup(item));
    } else if (item instanceof PDFDict) queue.push(...item.values());
    else if (item instanceof PDFArray) queue.push(...item.asArray());
    else if (item instanceof PDFStream) queue.push(...item.dict.values());
  }
  for (const [ref] of context.enumerateIndirectObjects()) {
    if (!used.has(ref)) context.delete(ref);
  }
}
