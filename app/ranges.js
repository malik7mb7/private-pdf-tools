import { ToolError } from "./errors.js";

const ARABIC_DIGITS = /[٠-٩۰-۹]/g;

/** Accept Arabic-Indic digits, the Arabic comma and the usual dash look-alikes. */
export function normalizeRangeText(text) {
  return String(text)
    .replace(ARABIC_DIGITS, (d) => String(d.charCodeAt(0) & 0xf))
    .replace(/[،;؛]/g, ",")
    .replace(/[‐-―−]/g, "-")
    .replace(/[\u200E\u200F\u061C]/g, "");
}

/**
 * Parse "1-3, 5, 8-" into groups of zero-based page indexes, one group per part.
 * "8-" means from 8 to the end and "-3" means from 1 to 3. "5-2" counts down.
 */
export function parseRanges(text, pageCount) {
  const parts = normalizeRangeText(text).split(",").map((p) => p.trim()).filter(Boolean);
  if (!parts.length) throw new ToolError("rangeEmpty");
  return parts.map((part) => {
    const m = part.match(/^(\d*)\s*(-?)\s*(\d*)$/);
    if (!m || (!m[1] && !m[3]) || (!m[2] && m[1] && m[3])) throw new ToolError("rangeSyntax", { part });
    const from = m[1] ? Number(m[1]) : 1;
    const to = m[3] ? Number(m[3]) : m[2] ? pageCount : from;
    for (const n of [from, to]) {
      if (n < 1 || n > pageCount) throw new ToolError("rangeOutside", { page: n, pages: pageCount });
    }
    const step = from <= to ? 1 : -1;
    return Array.from({ length: Math.abs(to - from) + 1 }, (_, i) => from - 1 + i * step);
  });
}
