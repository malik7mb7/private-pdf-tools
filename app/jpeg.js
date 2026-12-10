/**
 * Remove EXIF (APP1) blocks from a JPEG. PDF viewers ignore the EXIF orientation,
 * but a browser applies it while decoding, which would turn the picture.
 */
export function stripExif(bytes) {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return bytes;
  const keep = [bytes.subarray(0, 2)];
  let pos = 2;
  let removed = false;
  while (pos + 4 <= bytes.length && bytes[pos] === 0xff) {
    const marker = bytes[pos + 1];
    if (marker === 0xda) break; // image data starts
    const end = pos + 2 + ((bytes[pos + 2] << 8) | bytes[pos + 3]);
    if (end > bytes.length || end < pos + 4) break;
    if (marker === 0xe1) removed = true;
    else keep.push(bytes.subarray(pos, end));
    pos = end;
  }
  if (!removed) return bytes;
  keep.push(bytes.subarray(pos));
  const out = new Uint8Array(keep.reduce((n, part) => n + part.length, 0));
  let offset = 0;
  for (const part of keep) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}
