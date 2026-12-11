// "Signing" here means drawing a picture of a signature on a page. It is not a
// cryptographic (digital) signature and proves nothing about who placed it.
import {
  PDFArray, PDFDict, PDFName, degrees, concatTransformationMatrix, drawObject, popGraphicsState, pushGraphicsState,
} from "../vendor/pdf-lib/pdf-lib.esm.min.js";
import { ToolError } from "./errors.js";
import { dropUnused } from "./pdf-gc.js";

/** The part of the page a viewer shows, and how it is turned. */
export function pageView(page) {
  const media = page.getMediaBox();
  const crop = page.getCropBox();
  const left = Math.max(media.x, crop.x);
  const bottom = Math.max(media.y, crop.y);
  let width = Math.min(media.x + media.width, crop.x + crop.width) - left;
  let height = Math.min(media.y + media.height, crop.y + crop.height) - bottom;
  let box = { x: left, y: bottom, width, height };
  if (!(width > 0 && height > 0)) box = media;
  const rotation = ((page.getRotation().angle % 360) + 360) % 360;
  const turned = rotation === 90 || rotation === 270;
  ({ width, height } = box);
  return { box, rotation, width: turned ? height : width, height: turned ? width : height };
}

/** A point measured from the top left of the shown page, in PDF coordinates. */
export function toPdfPoint({ box, rotation }, u, v) {
  const { x, y, width, height } = box;
  if (rotation === 90) return { x: x + v, y: y + u };
  if (rotation === 180) return { x: x + width - u, y: y + v };
  if (rotation === 270) return { x: x + width - v, y: y + height - u };
  return { x: x + u, y: y + height - v };
}

const key = (text) => PDFName.of(text);

/**
 * Pages can share their content list, resource dictionary or annotation list.
 * Give this page its own copies, so that signing it changes no other page.
 */
function unshare(context, node) {
  for (const entry of ["Contents", "Annots"]) {
    const list = context.lookup(node.get(key(entry)));
    if (list instanceof PDFArray) node.set(key(entry), context.obj(list.asArray().slice()));
  }
  const resources = node.Resources();
  if (!resources) return;
  const own = resources.clone(context);
  for (const group of ["Font", "XObject", "ExtGState"]) {
    const dict = context.lookup(own.get(key(group)));
    if (dict instanceof PDFDict) own.set(key(group), dict.clone(context));
  }
  node.set(key("Resources"), own);
}

/** True when a visible annotation or form field lies where the picture goes. */
function overlapsAnnotation(context, node, [left, bottom, right, top]) {
  const annots = context.lookup(node.get(key("Annots")));
  if (!(annots instanceof PDFArray)) return false;
  return annots.asArray().some((ref) => {
    const annotation = context.lookup(ref);
    if (!(annotation instanceof PDFDict)) return false;
    const subtype = annotation.get(key("Subtype"));
    if (subtype === key("Popup") || (subtype === key("Link") && !annotation.has(key("AP")))) return false;
    const flags = context.lookup(annotation.get(key("F")))?.asNumber() ?? 0;
    if (flags & (2 | 32)) return false; // hidden or not shown on screen
    const rect = context.lookup(annotation.get(key("Rect")));
    if (!(rect instanceof PDFArray) || rect.size() !== 4) return false;
    const [x1, y1, x2, y2] = [0, 1, 2, 3].map((i) => context.lookup(rect.get(i)).asNumber());
    return Math.min(x1, x2) < right && Math.max(x1, x2) > left && Math.min(y1, y2) < top && Math.max(y1, y2) > bottom;
  });
}

/** Add the picture as the last annotation, which viewers draw above the others. */
function addStamp(context, page, image, { corner, width, height, rotation }, [left, bottom, right, top]) {
  const angle = (rotation * Math.PI) / 180;
  const cos = Math.round(Math.cos(angle));
  const sin = Math.round(Math.sin(angle));
  const appearance = context.register(context.formXObject([
    pushGraphicsState(),
    concatTransformationMatrix(width * cos, width * sin, -height * sin, height * cos, corner.x - left, corner.y - bottom),
    drawObject("Signature"),
    popGraphicsState(),
  ], { BBox: [0, 0, right - left, top - bottom], Resources: { XObject: { Signature: image.ref } } }));
  page.node.addAnnot(context.register(context.obj({
    Type: "Annot", Subtype: "Stamp", Rect: [left, bottom, right, top], F: 4 | 128, // print, locked
    P: page.ref, AP: { N: appearance },
  })));
}

/**
 * Place a PNG on one page and return the new file.
 * `place` uses fractions of the shown page: x and y of the top left corner and the
 * width. The height follows the picture's own shape.
 */
export async function stampSignature(doc, { pageIndex, place, png }) {
  const pages = doc.getPages();
  const page = pages[pageIndex];
  if (!page) throw new ToolError("rangeOutside", { page: pageIndex + 1, pages: pages.length });
  const image = await doc.embedPng(png);
  const view = pageView(page);
  const clamp = (value, max) => Math.min(Math.max(value, 0), Math.max(max, 0));
  let width = Math.min(Math.max(place.width, 0.02), 1) * view.width;
  let height = (width * image.height) / image.width;
  if (height > view.height) {
    width *= view.height / height;
    height = view.height;
  }
  const u = clamp(place.x * view.width, view.width - width);
  const v = clamp(place.y * view.height, view.height - height);
  const corner = toPdfPoint(view, u, v + height); // bottom left of the picture as seen
  const far = toPdfPoint(view, u + width, v);
  const near = toPdfPoint(view, u, v + height);
  const box = [Math.min(near.x, far.x), Math.min(near.y, far.y), Math.max(near.x, far.x), Math.max(near.y, far.y)];
  unshare(doc.context, page.node);
  if (overlapsAnnotation(doc.context, page.node, box)) {
    await image.embed();
    addStamp(doc.context, page, image, { corner, width, height, rotation: view.rotation }, box);
  } else {
    page.drawImage(image, { x: corner.x, y: corner.y, width, height, rotate: degrees(view.rotation) });
  }
  // The file is written anew. Objects that nothing uses any more, such as parts that
  // an earlier edit of the file removed, are not written again.
  await doc.flush();
  dropUnused(doc.context);
  return doc.save({ useObjectStreams: true, updateFieldAppearances: false });
}

/** The smallest rectangle that holds every visible pixel of RGBA data, or null. */
export function inkBounds(data, width, height, threshold = 8) {
  let left = width;
  let top = height;
  let right = -1;
  let bottom = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (data[(y * width + x) * 4 + 3] <= threshold) continue;
      if (x < left) left = x;
      if (x > right) right = x;
      if (y < top) top = y;
      bottom = y;
    }
  }
  return right < 0 ? null : { x: left, y: top, width: right - left + 1, height: bottom - top + 1 };
}
