import { MESSAGES, translate, errorKey } from "./i18n.js";
import { ToolError } from "./errors.js";
import { LIMITS, checkSizes } from "./limits.js";
import { parseRanges } from "./ranges.js";
import { loadPdf, hasDigitalSignature, hasForm, hasLayers, losesFormValues } from "./pdf-load.js";
import { liveText, fileFacts } from "./live.js";
import { mergeDocs, splitDoc, groupLabel } from "./pdf-pages.js";
import { compressDoc } from "./pdf-compress.js";
import { stampSignature } from "./pdf-sign.js";
import { recodeJpeg } from "./recode.js";
import { zipParts, zipFits } from "./zip.js";
import { stem, formatSize } from "./names.js";
import { openPreview } from "./preview.js";
import { drawingPad, typedCanvas, toStamp } from "./signature.js";
import { focusAfter } from "./focus.js";

const $ = (selector) => document.querySelector(selector);
const el = (tag, properties = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), properties);
  node.append(...children);
  return node;
};

let lang = "en";
const t = (key, params) => translate(lang, key, params);

/* ---------- language ---------- */

const live = liveText();
const say = live.say;
// Built outside the job functions, so that these makers cannot keep a file in memory.
const text = (key, params) => () => t(key, params);
const fileText = ({ name, size, pages }) => () => t("fileInfo", { name, size: formatSize(size, lang), pages });
const compressedText = (before, after, percent, images) => () =>
  t("compressed", { before: formatSize(before, lang), after: formatSize(after, lang), percent, images });

function setLanguage(next) {
  lang = next;
  document.documentElement.lang = lang;
  document.documentElement.dir = lang === "ar" ? "rtl" : "ltr";
  document.title = t("title");
  for (const node of document.querySelectorAll("[data-i18n]")) node.textContent = t(node.dataset.i18n);
  for (const node of document.querySelectorAll("[data-i18n-label]")) node.setAttribute("aria-label", t(node.dataset.i18nLabel));
  $("#lang").textContent = t("other");
  $("#lang").lang = lang === "ar" ? "en" : "ar";
  live.refresh();
}

/* ---------- shared pieces ---------- */

const outputs = new Map(); // panel -> object URLs to free

function clearOutput(panel) {
  for (const url of outputs.get(panel) ?? []) URL.revokeObjectURL(url);
  outputs.set(panel, []);
  panel.querySelector(".out").replaceChildren();
  live.prune();
}

const note = (panel, className, make) => panel.querySelector(".out").append(say(el("p", { className }), make));

// Without a file name the leading "{name}: " is removed.
const errorText = (key, params) => () => t(key, params).replace(/^\u2068\u2069:\s*/, "");

function describe(error) {
  if (error instanceof ToolError) return errorText(errorKey(error.code), { name: "", ...error.params });
  console.error(error);
  if (error instanceof RangeError) return () => t("errMemory");
  return () => t("errUnknown");
}

const showError = (panel, error) => note(panel, "notice error", describe(error));

function downloadLink(panel, parts, name, labelKey = "download") {
  const url = URL.createObjectURL(new Blob(parts, { type: name.endsWith(".zip") ? "application/zip" : "application/pdf" }));
  outputs.get(panel).push(url);
  return say(el("a", { href: url, download: name }), text(labelKey, { name }));
}

const result = (panel, ...children) => panel.querySelector(".out").append(el("div", { className: "done" }, ...children));

let busy = false;
const pause = () => new Promise((resolve) => setTimeout(resolve)); // lets the page repaint

/** Run one job at a time, with the controls off and errors shown in the panel. */
async function job(panel, work) {
  if (busy) return;
  busy = true;
  const controls = [...document.querySelectorAll("input, select, button:not(#lang)")].filter((c) => !c.disabled);
  controls.forEach((c) => (c.disabled = true));
  // Outside .out, so that clearing old results does not remove it.
  const status = say(el("p", { className: "hint status", role: "status" }), text("working"));
  panel.querySelector(".out").before(status);
  let painted = performance.now();
  try {
    await pause();
    await work(async (done, total) => {
      if (performance.now() - painted < 100) return; // repainting every step is slow
      say(status, text("progress", { done, total }));
      await pause();
      painted = performance.now();
    });
  } catch (error) {
    showError(panel, error);
  } finally {
    status.remove();
    live.prune();
    controls.forEach((c) => (c.disabled = false));
    busy = false;
    // Merge list buttons made during the job were made disabled; draw them again, now enabled.
    if (panel === mergePanel) drawMergeList();
    refreshButtons();
  }
}

function warnings(panel, name, { doc, repaired }) {
  const add = (key) => note(panel, "notice", text(key, { name }));
  // Only merge and split rebuild the document; the other tools keep layers and forms.
  const rebuilds = panel.id === "panel-merge" || panel.id === "panel-split";
  if (repaired) add("warnRepaired");
  if (hasDigitalSignature(doc)) add("warnSigned");
  if (rebuilds && hasLayers(doc)) add("warnLayers");
  if (rebuilds && losesFormValues(doc)) add("warnFormValues");
  else if (hasForm(doc)) add("warnForm");
}

/** Read and open one file, with its warnings. Throws a ToolError that says why not. */
async function openFile(panel, file) {
  const check = checkSizes([file.size]);
  if (check.error) throw new ToolError(check.error, { name: file.name, max: check.max });
  if (check.warn) note(panel, "notice", text("warnLarge"));
  await pause();
  let bytes;
  try {
    bytes = new Uint8Array(await file.arrayBuffer());
  } catch (error) {
    throw new ToolError(error instanceof RangeError ? "memory" : "unreadable", { name: file.name });
  }
  const loaded = await loadPdf(bytes, { name: file.name });
  warnings(panel, file.name, loaded);
  return { entry: { name: file.name, bytes, pages: loaded.doc.getPageCount() }, loaded };
}

/** Every operation changes the opened document, so each run opens the bytes again. */
const reopen = async (file) => (await loadPdf(file.bytes, { name: file.name })).doc;

/* ---------- merge ---------- */

const mergePanel = $("#panel-merge");
let mergeFiles = [];

function drawMergeList(focus) {
  const button = (key, i, disabled, action) => {
    // While a job runs (files still loading), a click here would clear the notices shown so far.
    const node = say(el("button", { type: "button", disabled: disabled || busy }), text(key));
    node.dataset.action = key;
    // A screen reader says which file the button is for.
    node.setAttribute("aria-describedby", `merge-file-${i}`);
    node.addEventListener("click", () => {
      action();
      clearOutput(mergePanel);
      drawMergeList(focusAfter(key, i, mergeFiles.length) ?? "input");
    });
    return node;
  };
  const swap = (a, b) => ([mergeFiles[a], mergeFiles[b]] = [mergeFiles[b], mergeFiles[a]]);
  $("#merge-list").replaceChildren(...mergeFiles.map((file, i) => el("li", {},
    say(el("span", { className: "name", id: `merge-file-${i}` }), fileText(fileFacts(file))),
    button("moveUp", i, i === 0, () => swap(i, i - 1)),
    button("moveDown", i, i === mergeFiles.length - 1, () => swap(i, i + 1)),
    button("remove", i, false, () => mergeFiles.splice(i, 1)),
  )));
  live.prune();
  refreshButtons();
  // The pressed button was replaced, so put the keyboard focus back where it belongs.
  if (focus === "input") $("#merge-files").focus();
  else if (focus) $("#merge-list").children[focus.index]?.querySelector(`[data-action="${focus.key}"]`)?.focus();
}

const addMergeFiles = (files) => job(mergePanel, async () => {
  clearOutput(mergePanel);
  const held = () => mergeFiles.reduce((sum, f) => sum + f.bytes.length, 0);
  const before = held();
  for (const file of files) {
    // One bad file must not stop the others.
    try {
      const check = checkSizes([...mergeFiles.map((f) => f.bytes.length), file.size]);
      if (check.error) throw new ToolError(check.error, { name: file.name, max: check.max });
      mergeFiles.push((await openFile(mergePanel, file)).entry);
      drawMergeList();
    } catch (error) {
      showError(mergePanel, error);
    }
  }
  // openFile warns about one large file; this covers many smaller ones.
  if (before <= LIMITS.warnBytes && held() > LIMITS.warnBytes) note(mergePanel, "notice", text("warnLarge"));
});

$("#merge-run").addEventListener("click", () => job(mergePanel, async () => {
  clearOutput(mergePanel);
  const docs = [];
  for (const file of mergeFiles) {
    const loaded = await loadPdf(file.bytes, { name: file.name });
    warnings(mergePanel, file.name, loaded);
    docs.push(loaded.doc);
  }
  const bytes = await mergeDocs(docs);
  const name = `${stem(mergeFiles[0].name)}-merged.pdf`;
  result(mergePanel, say(el("p"), text("done")), downloadLink(mergePanel, [bytes], name));
}));

/* ---------- single-file panels ---------- */

const single = { split: null, compress: null, sign: null };

function showInfo(kind) {
  const node = $(`#${kind}-info`);
  if (!single[kind]) live.forget(node);
  else say(node, fileText(fileFacts(single[kind])));
}

const chooseFile = (kind, file) => job($(`#panel-${kind}`), async () => {
  const panel = $(`#panel-${kind}`);
  clearOutput(panel);
  single[kind] = null;
  showInfo(kind);
  if (kind === "sign") await closePreview();
  single[kind] = (await openFile(panel, file)).entry;
  showInfo(kind);
  if (kind === "sign") await startPreview();
});

/* ---------- split ---------- */

const splitMode = () => document.querySelector('input[name="split-mode"]:checked').value;
for (const radio of document.querySelectorAll('input[name="split-mode"]')) {
  radio.addEventListener("change", () => {
    $("#split-ranges").disabled = splitMode() === "each";
  });
}

$("#split-run").addEventListener("click", () => job($("#panel-split"), async (progress) => {
  const panel = $("#panel-split");
  const file = single.split;
  clearOutput(panel);
  // The controls are disabled while a job runs, so read them by value only.
  const mode = splitMode();
  let groups = mode === "each"
    ? Array.from({ length: file.pages }, (_, i) => [i])
    : parseRanges($("#split-ranges").value, file.pages);
  if (mode === "one") groups = [groups.flat()];
  if (groups.length > LIMITS.maxSplitFiles) throw new ToolError("tooManyFiles", { max: LIMITS.maxSplitFiles });
  const loaded = await loadPdf(file.bytes, { name: file.name });
  warnings(panel, file.name, loaded);
  const parts = await splitDoc(loaded.doc, groups, progress);

  const used = new Set();
  const files = parts.map((bytes, i) => {
    const base = mode === "one" ? `${stem(file.name)}-pages` : `${stem(file.name)}-${groupLabel(groups[i])}`;
    let name = `${base}.pdf`;
    for (let n = 2; used.has(name); n++) name = `${base}-${n}.pdf`;
    used.add(name);
    return { name, bytes };
  });
  if (files.length === 1) {
    result(panel, say(el("p"), text("done")), downloadLink(panel, [files[0].bytes], files[0].name));
    return;
  }
  result(panel,
    say(el("p"), text("doneMany", { count: files.length })),
    zipFits(files)
      ? el("p", {}, downloadLink(panel, zipParts(files), `${stem(file.name)}-split.zip`, "downloadZip"))
      : say(el("p"), text("zipTooLarge")),
    el("ul", { className: "links" }, ...files.map((f) => el("li", {}, downloadLink(panel, [f.bytes], f.name)))),
  );
}));

/* ---------- compress ---------- */

$("#compress-run").addEventListener("click", () => job($("#panel-compress"), async (progress) => {
  const panel = $("#panel-compress");
  const file = single.compress;
  clearOutput(panel);
  const preset = document.querySelector('input[name="preset"]:checked').value;
  const loaded = await loadPdf(file.bytes, { name: file.name });
  warnings(panel, file.name, loaded);
  const out = await compressDoc(loaded.doc, { preset, recode: recodeJpeg, original: file.bytes, onProgress: progress });
  if (!out.shrunk) {
    note(panel, "notice", text("notSmaller"));
    return;
  }
  const percent = Math.max(1, Math.round((1 - out.after / out.before) * 100));
  result(panel,
    say(el("p"), compressedText(out.before, out.after, percent, out.images.recoded)),
    downloadLink(panel, [out.bytes], `${stem(file.name)}-compressed.pdf`));
}));

/* ---------- sign ---------- */

const signPanel = $("#panel-sign");
const canvas = $("#preview");
const stampImage = $("#stamp");
const place = { x: 0.55, y: 0.78 };
let preview = null;
let stamp = null;
let stampVersion = 0;

const ink = () => $("#sig-ink").value;
const sigKind = () => document.querySelector('input[name="sig-kind"]:checked').value;
const pad = drawingPad($("#pad"), ink, () => updateStamp());

function positionStamp() {
  stampImage.hidden = !stamp || !canvas.width;
  if (stampImage.hidden) return;
  // Same limits as stampSignature, so the preview shows what will be saved.
  const aspect = stamp.height / stamp.width;
  let width = Number($("#sign-size").value) / 100;
  let height = (width * aspect * canvas.width) / canvas.height;
  if (height > 1) {
    width /= height;
    height = 1;
  }
  place.x = Math.min(Math.max(place.x, 0), 1 - width);
  place.y = Math.min(Math.max(place.y, 0), 1 - height);
  stampImage.style.left = `${place.x * 100}%`;
  stampImage.style.top = `${place.y * 100}%`;
  stampImage.style.width = `${width * 100}%`;
}

async function updateStamp() {
  const version = ++stampVersion;
  let source = null;
  if (sigKind() === "draw") {
    if (!pad.isEmpty()) source = $("#pad");
  } else if ($("#sig-text").value.trim()) {
    source = typedCanvas($("#sig-text").value.trim(), Number($("#sig-font").value), ink());
  }
  const next = source ? await toStamp(source) : null;
  if (version !== stampVersion) {
    if (next) URL.revokeObjectURL(next.url);
    return;
  }
  if (stamp) URL.revokeObjectURL(stamp.url);
  stamp = next;
  if (stamp) stampImage.src = stamp.url;
  else stampImage.removeAttribute("src");
  positionStamp();
  refreshButtons();
}

function clearCanvas() {
  canvas.width = canvas.height = 0;
  positionStamp();
}

async function closePreview() {
  $("#place").hidden = true;
  clearCanvas();
  const old = preview;
  preview = null;
  await old?.close();
}

let renderVersion = 0;
async function showPage() {
  const version = ++renderVersion;
  const input = $("#sign-page");
  const pageNumber = Math.min(Math.max(Math.trunc(Number(input.value)) || 1, 1), single.sign.pages);
  input.value = pageNumber;
  $("#preview-error").hidden = true;
  clearCanvas();
  if (!preview) {
    $("#preview-error").hidden = false;
    return;
  }
  try {
    await preview.render(pageNumber, canvas, signPanel.clientWidth - 40);
    if (version !== renderVersion) return;
  } catch (error) {
    if (version !== renderVersion) return;
    console.error(error);
    $("#preview-error").hidden = false;
  }
  positionStamp();
}

async function startPreview() {
  $("#place").hidden = false;
  $("#sign-page").max = single.sign.pages;
  $("#sign-page").value = single.sign.pages; // signatures usually go on the last page
  try {
    preview = await openPreview(single.sign.bytes);
  } catch (error) {
    console.error(error);
  }
  await showPage();
}

$("#sign-page").addEventListener("change", () => single.sign && showPage());
$("#sign-size").addEventListener("input", positionStamp);
$("#sig-text").addEventListener("input", updateStamp);
$("#sig-font").addEventListener("change", updateStamp);
$("#sig-ink").addEventListener("change", () => {
  pad.repaint();
  updateStamp();
});
$("#pad-clear").addEventListener("click", () => pad.clear());
for (const radio of document.querySelectorAll('input[name="sig-kind"]')) {
  radio.addEventListener("change", () => {
    $("#sig-draw").hidden = sigKind() !== "draw";
    $("#sig-type").hidden = sigKind() !== "type";
    updateStamp();
  });
}

/** Where a pointer is on the shown page, as fractions from the top left. */
function onPage(event) {
  const box = canvas.getBoundingClientRect();
  return { x: (event.clientX - box.left) / box.width, y: (event.clientY - box.top) / box.height };
}

canvas.addEventListener("click", (event) => {
  if (stampImage.hidden) return;
  const at = onPage(event);
  const box = stampImage.getBoundingClientRect();
  const page = canvas.getBoundingClientRect();
  place.x = at.x - box.width / page.width / 2;
  place.y = at.y - box.height / page.height / 2;
  positionStamp();
});

let drag = null;
stampImage.addEventListener("pointerdown", (event) => {
  event.preventDefault();
  stampImage.setPointerCapture(event.pointerId);
  const at = onPage(event);
  drag = { x: at.x - place.x, y: at.y - place.y };
});
stampImage.addEventListener("pointermove", (event) => {
  if (!drag) return;
  const at = onPage(event);
  place.x = at.x - drag.x;
  place.y = at.y - drag.y;
  positionStamp();
});
for (const type of ["pointerup", "pointercancel"]) stampImage.addEventListener(type, () => (drag = null));
stampImage.addEventListener("keydown", (event) => {
  const step = event.shiftKey ? 0.05 : 0.01;
  const move = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[event.key];
  if (!move) return;
  event.preventDefault();
  place.x += move[0];
  place.y += move[1];
  positionStamp();
});

$("#sign-run").addEventListener("click", () => job(signPanel, async () => {
  const file = single.sign;
  clearOutput(signPanel);
  if (!stamp) throw new ToolError("noSignature");
  const loaded = await loadPdf(file.bytes, { name: file.name });
  warnings(signPanel, file.name, loaded);
  const bytes = await stampSignature(loaded.doc, {
    pageIndex: Number($("#sign-page").value) - 1,
    place: { x: place.x, y: place.y, width: Number($("#sign-size").value) / 100 },
    png: stamp.png,
  });
  result(signPanel, say(el("p"), text("done")), downloadLink(signPanel, [bytes], `${stem(file.name)}-signed.pdf`));
}));

/* ---------- start ---------- */

function refreshButtons() {
  if (busy) return;
  $("#merge-run").disabled = mergeFiles.length < 2;
  $("#split-run").disabled = !single.split;
  $("#compress-run").disabled = !single.compress;
  $("#sign-run").disabled = !single.sign || !stamp;
}

const tabs = [...document.querySelectorAll('[role="tab"]')];
function selectTab(tab) {
  for (const other of tabs) {
    const selected = other === tab;
    other.setAttribute("aria-selected", String(selected));
    other.tabIndex = selected ? 0 : -1;
    document.getElementById(other.getAttribute("aria-controls")).hidden = !selected;
  }
}
tabs.forEach((tab, i) => {
  tab.addEventListener("click", () => selectTab(tab));
  tab.addEventListener("keydown", (event) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    const forward = (event.key === "ArrowRight") === (lang !== "ar");
    const next = tabs[(i + (forward ? 1 : tabs.length - 1)) % tabs.length];
    selectTab(next);
    next.focus();
  });
});
selectTab(tabs[0]);

const receive = {
  merge: (files) => addMergeFiles(files),
  split: (files) => chooseFile("split", files[0]),
  compress: (files) => chooseFile("compress", files[0]),
  sign: (files) => chooseFile("sign", files[0]),
};
for (const zone of document.querySelectorAll("[data-drop]")) {
  const input = zone.querySelector("input");
  const accept = (list) => {
    const files = [...list];
    if (files.length && !busy) receive[zone.dataset.drop](files);
  };
  input.addEventListener("change", () => {
    accept(input.files);
    input.value = ""; // so the same file can be chosen again
  });
  zone.addEventListener("dragover", (event) => {
    event.preventDefault();
    zone.classList.add("over");
  });
  zone.addEventListener("dragleave", () => zone.classList.remove("over"));
  zone.addEventListener("drop", (event) => {
    event.preventDefault();
    zone.classList.remove("over");
    accept(event.dataTransfer.files);
  });
}
// A file dropped beside a drop zone must not make the browser leave the page.
for (const type of ["dragover", "drop"]) document.addEventListener(type, (event) => event.preventDefault());

$("#lang").addEventListener("click", () => {
  setLanguage(lang === "ar" ? "en" : "ar");
  try {
    localStorage.setItem("private-pdf-tools.lang", lang);
  } catch { /* storage can be blocked */ }
});
let saved = null;
try {
  saved = localStorage.getItem("private-pdf-tools.lang");
} catch { /* storage can be blocked */ }
setLanguage(saved === "ar" || saved === "en" ? saved : navigator.language?.startsWith("ar") ? "ar" : "en");
refreshButtons();
$("#boot").remove();
