// Reads a content stream far enough to know which named resources it uses.

const SPACE = "\0\t\n\f\r ";
const DELIMITER = `${SPACE}()<>[]{}/%`;

const isSpace = (c) => c !== undefined && SPACE.includes(c);
const decodeName = (raw) => raw.replace(/#([0-9a-fA-F]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));

/** operator -> [resource category, position of the name counted from the end] */
const USES = {
  Do: ["XObject", 1],
  Tf: ["Font", 2],
  gs: ["ExtGState", 1],
  cs: ["ColorSpace", 1],
  CS: ["ColorSpace", 1],
  scn: ["Pattern", 1],
  SCN: ["Pattern", 1],
  sh: ["Shading", 1],
  BDC: ["Properties", 1],
  DP: ["Properties", 1],
};

export const CATEGORIES = ["XObject", "Font", "ExtGState", "ColorSpace", "Pattern", "Shading", "Properties"];

export const emptyUse = () => Object.fromEntries(CATEGORIES.map((c) => [c, new Set()]));

/** Where the data of an inline image ends, or -1. */
function inlineImageEnd(text, start, length) {
  if (length !== undefined) {
    const after = /^[\0\t\n\f\r ]*EI(?![^\0\t\n\f\r ()<>[\]{}/%])/.exec(text.slice(start + length, start + length + 16));
    if (after) return start + length + after[0].length;
  }
  const marker = /[\0\t\n\f\r ]EI(?=[\0\t\n\f\r ()<>[\]/%]|$)/g;
  marker.lastIndex = Math.max(start - 1, 0);
  for (let found; (found = marker.exec(text)); ) {
    const end = found.index + 3;
    // Image data can hold "EI" by chance. Real content that follows is plain text.
    if (/^[\t\n\f\r -~]*$/.test(text.slice(end, end + 12))) return end;
  }
  return -1;
}

/**
 * Add the resource names a content stream uses to `use`.
 * Throws when the stream cannot be read with certainty.
 */
export function usedNames(bytes, use = emptyUse()) {
  const text = Array.from({ length: Math.ceil(bytes.length / 32768) }, (_, i) =>
    String.fromCharCode(...bytes.subarray(i * 32768, (i + 1) * 32768))).join("");
  const fail = () => {
    throw new Error("unreadable content stream");
  };
  let operands = []; // top level operands; a name is { name }, anything else null
  const open = []; // "[" and "<<" that are not closed yet
  let image = null; // keys and values between BI and ID
  let pos = 0;
  const push = (value) => {
    if (open.length) return;
    operands.push(value);
    if (operands.length > 64) operands = operands.slice(-8);
  };

  while (pos < text.length) {
    const c = text[pos];
    if (isSpace(c)) pos++;
    else if (c === "%") {
      while (pos < text.length && text[pos] !== "\n" && text[pos] !== "\r") pos++;
    } else if (c === "(") {
      let depth = 1;
      for (pos++; pos < text.length && depth; pos++) {
        if (text[pos] === "\\") pos++;
        else if (text[pos] === "(") depth++;
        else if (text[pos] === ")") depth--;
      }
      if (depth) fail();
      push(null);
    } else if (text.startsWith("<<", pos) || c === "[") {
      push(null);
      open.push(c === "[" ? "]" : ">>");
      pos += c === "[" ? 1 : 2;
    } else if (text.startsWith(">>", pos) || c === "]") {
      if (open.pop() !== (c === "]" ? "]" : ">>")) fail();
      pos += c === "]" ? 1 : 2;
    } else if (c === "<") {
      const end = text.indexOf(">", pos + 1);
      if (end < 0 || !/^[0-9a-fA-F\0\t\n\f\r ]*$/.test(text.slice(pos + 1, end))) fail();
      push(null);
      pos = end + 1;
    } else if (c === "/") {
      let end = pos + 1;
      while (end < text.length && !DELIMITER.includes(text[end])) end++;
      const name = decodeName(text.slice(pos + 1, end));
      // Inside an inline image, every name may be a colour space, also inside an array.
      if (image) image.push({ name, nested: open.length > 0 });
      push({ name });
      pos = end;
    } else if (DELIMITER.includes(c)) fail();
    else {
      let end = pos + 1;
      while (end < text.length && !DELIMITER.includes(text[end])) end++;
      const word = text.slice(pos, end);
      pos = end;
      if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(word) || word === "true" || word === "false" || word === "null") {
        if (image && !open.length) image.push({ number: Number(word) });
        push(null);
      } else if (open.length) fail(); // an operator cannot sit inside an array or dictionary
      else if (word === "BI") {
        image = [];
        operands = [];
      } else if (word === "ID") {
        if (!image) fail();
        let length;
        for (let i = 0; i < image.length; i++) {
          const key = image[i].name;
          if (key === "L" || key === "Length") length = image[i + 1]?.number;
          if (key !== "CS" && key !== "ColorSpace") continue;
          const value = image[i + 1];
          if (value?.name !== undefined) use.ColorSpace.add(value.name);
          for (let j = i + 1; image[j]?.nested; j++) use.ColorSpace.add(image[j].name);
        }
        if (text[pos] === "\r" && text[pos + 1] === "\n") pos += 2;
        else if (isSpace(text[pos])) pos++;
        pos = inlineImageEnd(text, pos, length);
        if (pos < 0) fail();
        image = null;
        operands = [];
      } else {
        const rule = Object.hasOwn(USES, word) ? USES[word] : null;
        const operand = rule && operands.at(-rule[1]);
        // BDC and DP take a tag first; only a name in second place is a resource.
        if (operand && !(rule[0] === "Properties" && operands.length < 2)) use[rule[0]].add(operand.name);
        operands = [];
      }
    }
  }
  if (open.length || image) fail();
  return use;
}
