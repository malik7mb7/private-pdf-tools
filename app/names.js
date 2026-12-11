/** A safe file name stem from the input file's name. Arabic letters are kept. */
export function stem(fileName) {
  const base = String(fileName)
    .replace(/\.pdf$/i, "")
    .replace(/[\u0000-\u001f\u007f<>:"/\\|?*\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g, "_")
    .replace(/^\.+/, "")
    .trim()
    .slice(0, 100);
  return base || "document";
}

export function formatSize(bytes, lang = "en") {
  const units = lang === "ar" ? ["بايت", "ك.ب", "م.ب"] : ["B", "KB", "MB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${unit ? value.toFixed(1) : value} ${units[unit]}`;
}
