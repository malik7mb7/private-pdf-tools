// Page preview with pdf.js. It runs on the main thread (no worker), so the page's
// Content-Security-Policy covers it and it cannot make network requests.
let library;

function loadLibrary() {
  return (library ??= (async () => {
    globalThis.pdfjsWorker = await import("../vendor/pdfjs/pdf.worker.min.mjs");
    return import("../vendor/pdfjs/pdf.min.mjs");
  })());
}

const MAX_CSS_WIDTH = 700;
const MAX_PIXELS = 4_000_000;

/**
 * Open a document for previews. Call close() when it is replaced.
 * `load` and `createCanvas` are replaced in tests.
 */
export async function openPreview(bytes, { load = loadLibrary, createCanvas = () => document.createElement("canvas") } = {}) {
  const pdfjs = await load();
  const task = pdfjs.getDocument({
    data: bytes.slice(), // pdf.js takes ownership of the buffer
    wasmUrl: new URL("../vendor/pdfjs/", import.meta.url).href,
    useWasm: false,
    useWorkerFetch: false,
    verbosity: 0,
  });
  const doc = await task.promise;
  let current = null;
  let latest = 0;

  return {
    /**
     * Draw one page. Resolves to false, leaving the canvas alone, when a newer call
     * has replaced this one.
     */
    async render(pageNumber, canvas, availableWidth) {
      const mine = ++latest;
      current?.cancel();
      const page = await doc.getPage(pageNumber);
      if (mine !== latest) return false;
      const natural = page.getViewport({ scale: 1 });
      const cssWidth = Math.min(MAX_CSS_WIDTH, availableWidth > 0 ? availableWidth : MAX_CSS_WIDTH);
      let scale = (cssWidth / natural.width) * Math.min(globalThis.devicePixelRatio || 1, 2);
      scale = Math.min(scale, Math.sqrt(MAX_PIXELS / (natural.width * natural.height)));
      const viewport = page.getViewport({ scale });
      // Draw off screen, so two renders never share one canvas.
      const buffer = createCanvas();
      buffer.width = Math.max(1, Math.round(viewport.width));
      buffer.height = Math.max(1, Math.round(viewport.height));
      current = page.render({ canvas: buffer, viewport });
      try {
        await current.promise;
      } catch (error) {
        if (mine !== latest) return false; // cancelled
        throw error;
      }
      if (mine !== latest) return false;
      canvas.width = buffer.width;
      canvas.height = buffer.height;
      canvas.style.width = `${cssWidth}px`;
      canvas.getContext("2d").drawImage(buffer, 0, 0);
      return true;
    },
    close: () => task.destroy(),
  };
}
