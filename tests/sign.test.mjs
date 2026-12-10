import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFDocument, degrees } from "../vendor/pdf-lib/pdf-lib.esm.min.js";
import { loadPdf } from "../app/pdf-load.js";
import { stampSignature, pageView, toPdfPoint, inkBounds } from "../app/pdf-sign.js";
import { makePdf, pageContent, pageLabels, png } from "./helpers.mjs";

const open = async (bytes) => (await loadPdf(bytes)).doc;

/** Follow q, Q and cm up to the picture and return its four corners on the page. */
function imageCorners(content) {
  const multiply = (a, b) => [
    a[0] * b[0] + a[1] * b[2], a[0] * b[1] + a[1] * b[3],
    a[2] * b[0] + a[3] * b[2], a[2] * b[1] + a[3] * b[3],
    a[4] * b[0] + a[5] * b[2] + b[4], a[4] * b[1] + a[5] * b[3] + b[5],
  ];
  let matrix = [1, 0, 0, 1, 0, 0];
  const stack = [];
  const operands = [];
  for (const token of content.split(/\s+/)) {
    if (token === "q") stack.push(matrix);
    else if (token === "Q") matrix = stack.pop();
    else if (token === "cm") matrix = multiply(operands.slice(-6).map(Number), matrix);
    else if (token === "Do") {
      const [a, b, c, d, e, f] = matrix;
      return [[0, 0], [1, 0], [0, 1], [1, 1]].map(([x, y]) => [a * x + c * y + e, b * x + d * y + f]);
    }
    operands.push(token);
  }
  throw new Error("no picture on the page");
}

/** Where a PDF point appears on the shown page, measured from its top left. */
function shown([x, y], { box, rotation }) {
  const dx = x - box.x;
  const dy = y - box.y;
  if (rotation === 90) return [dy, dx];
  if (rotation === 180) return [box.width - dx, dy];
  if (rotation === 270) return [box.height - dy, box.width - dx];
  return [dx, box.height - dy];
}

const near = (actual, expected) => actual.forEach((v, i) => assert.ok(Math.abs(v - expected[i]) < 0.01, `${actual} != ${expected}`));

for (const rotation of [0, 90, 180, 270, -90]) {
  test(`the signature lands where it was placed, upright, on a page turned ${rotation}`, async () => {
    const bytes = await makePdf(["page"], {
      edit(doc) {
        const page = doc.getPage(0);
        page.setRotation(degrees(rotation));
        page.setCropBox(30, 40, 200, 300); // the shown part does not start at the origin
      },
    });
    const place = { x: 0.1, y: 0.2, width: 0.4 };
    const doc = await open(bytes);
    const view = pageView(doc.getPage(0));
    const out = await stampSignature(doc, { pageIndex: 0, place, png: png(100, 50) });
    const result = await PDFDocument.load(out, { updateMetadata: false });
    const [bottomLeft, bottomRight, topLeft] = imageCorners(pageContent(result, 0)).map((c) => shown(c, view));
    const width = place.width * view.width;
    const left = place.x * view.width;
    const top = place.y * view.height;
    near(topLeft, [left, top]);
    near(bottomLeft, [left, top + width / 2]);
    near(bottomRight, [left + width, top + width / 2]);
  });
}

test("the signature is kept inside the page", async () => {
  const doc = await open(await makePdf(["page"]));
  const out = await stampSignature(doc, { pageIndex: 0, place: { x: 2, y: 2, width: 0.5 }, png: png(100, 50) });
  const result = await PDFDocument.load(out, { updateMetadata: false });
  const [bottomLeft, bottomRight] = imageCorners(pageContent(result, 0));
  near(bottomLeft, [150, 0]);
  near(bottomRight, [300, 0]);
});

test("a very tall signature is scaled to fit", async () => {
  const doc = await open(await makePdf(["page"]));
  const out = await stampSignature(doc, { pageIndex: 0, place: { x: 0, y: 0, width: 0.9 }, png: png(10, 100) });
  const result = await PDFDocument.load(out, { updateMetadata: false });
  const [bottomLeft, bottomRight, topLeft] = imageCorners(pageContent(result, 0));
  near([topLeft[1] - bottomLeft[1], bottomRight[0] - bottomLeft[0]], [400, 40]);
});

test("only the chosen page changes and a missing page is refused", async () => {
  const bytes = await makePdf(["one", "two"]);
  const out = await stampSignature(await open(bytes), { pageIndex: 1, place: { x: 0, y: 0, width: 0.3 }, png: png(20, 10) });
  const result = await PDFDocument.load(out, { updateMetadata: false });
  assert.equal(pageContent(result, 0).includes(" Do"), false);
  assert.equal(pageContent(result, 1).includes(" Do"), true);
  assert.deepEqual(await pageLabels(out, ["one", "two"]), ["one", "two"]);
  await assert.rejects(
    stampSignature(await open(bytes), { pageIndex: 5, place: { x: 0, y: 0, width: 0.3 }, png: png(2, 2) }),
    (error) => error.code === "rangeOutside",
  );
});

test("display points map to the right page corners", () => {
  const view = (rotation) => ({ box: { x: 10, y: 20, width: 100, height: 200 }, rotation });
  assert.deepEqual(toPdfPoint(view(0), 0, 0), { x: 10, y: 220 });
  assert.deepEqual(toPdfPoint(view(90), 0, 0), { x: 10, y: 20 });
  assert.deepEqual(toPdfPoint(view(180), 0, 0), { x: 110, y: 20 });
  assert.deepEqual(toPdfPoint(view(270), 0, 0), { x: 110, y: 220 });
});

test("ink bounds ignore transparent margins", () => {
  const data = new Uint8ClampedArray(10 * 5 * 4);
  assert.equal(inkBounds(data, 10, 5), null);
  data[(1 * 10 + 2) * 4 + 3] = 255;
  data[(3 * 10 + 7) * 4 + 3] = 255;
  assert.deepEqual(inkBounds(data, 10, 5), { x: 2, y: 1, width: 6, height: 3 });
});
