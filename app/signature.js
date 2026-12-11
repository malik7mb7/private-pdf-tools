// Turns a drawing or a typed name into a trimmed, transparent PNG.
import { inkBounds } from "./pdf-sign.js";

const FONTS = [
  '"Segoe Script", "Brush Script MT", "Aref Ruqaa", "Traditional Arabic", cursive',
  '"Times New Roman", "Amiri", "Sakkal Majalla", "Geeza Pro", serif',
  'system-ui, "Segoe UI", Tahoma, Arial, sans-serif',
];

export function drawingPad(canvas, getInk, onChange) {
  const context = canvas.getContext("2d", { willReadFrequently: true });
  let strokes = [];
  let stroke = null;

  const paint = () => {
    context.clearRect(0, 0, canvas.width, canvas.height);
    context.lineWidth = 5;
    context.lineCap = context.lineJoin = "round";
    context.strokeStyle = context.fillStyle = getInk();
    for (const points of strokes) {
      context.beginPath();
      if (points.length === 1) {
        context.arc(points[0].x, points[0].y, 2.5, 0, Math.PI * 2);
        context.fill();
        continue;
      }
      context.moveTo(points[0].x, points[0].y);
      for (const p of points.slice(1)) context.lineTo(p.x, p.y);
      context.stroke();
    }
  };
  const point = (event) => {
    const box = canvas.getBoundingClientRect();
    return {
      x: ((event.clientX - box.left) / box.width) * canvas.width,
      y: ((event.clientY - box.top) / box.height) * canvas.height,
    };
  };
  const end = () => {
    if (!stroke) return;
    stroke = null;
    onChange();
  };
  canvas.addEventListener("pointerdown", (event) => {
    event.preventDefault();
    canvas.setPointerCapture(event.pointerId);
    stroke = [point(event)];
    strokes.push(stroke);
    paint();
  });
  canvas.addEventListener("pointermove", (event) => {
    if (!stroke) return;
    stroke.push(point(event));
    paint();
  });
  canvas.addEventListener("pointerup", end);
  canvas.addEventListener("pointercancel", end);

  return {
    clear() {
      strokes = [];
      stroke = null;
      paint();
      onChange();
    },
    repaint: paint,
    isEmpty: () => strokes.length === 0,
  };
}

/** Right to left when the name holds Hebrew or Arabic letters, also in presentation forms. */
export const textDirection = (text) => (/[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc]/.test(text) ? "rtl" : "ltr");

/** Draw a typed name. The browser shapes Arabic letters, so no PDF font is needed. */
export function typedCanvas(text, fontIndex, ink) {
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d", { willReadFrequently: true });
  const font = `96px ${FONTS[fontIndex] ?? FONTS[0]}`;
  context.font = font;
  canvas.width = Math.min(Math.ceil(context.measureText(text).width) + 200, 4000);
  canvas.height = 300;
  context.font = font; // resizing a canvas resets it
  context.fillStyle = ink;
  context.textAlign = "center";
  context.textBaseline = "middle";
  context.direction = textDirection(text);
  context.fillText(text, canvas.width / 2, canvas.height / 2, canvas.width - 40);
  return canvas;
}

/** Crop to the ink and return { png, url, width, height }, or null when blank. */
export async function toStamp(canvas) {
  const { width, height } = canvas;
  const data = canvas.getContext("2d").getImageData(0, 0, width, height).data;
  const box = inkBounds(data, width, height);
  if (!box) return null;
  const out = document.createElement("canvas");
  out.width = box.width;
  out.height = box.height;
  out.getContext("2d").drawImage(canvas, box.x, box.y, box.width, box.height, 0, 0, box.width, box.height);
  const blob = await new Promise((resolve) => out.toBlob(resolve, "image/png"));
  return { png: new Uint8Array(await blob.arrayBuffer()), url: URL.createObjectURL(blob), width: box.width, height: box.height };
}
