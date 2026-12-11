// Everything happens in the memory of one browser tab, so sizes are bounded.
export const LIMITS = {
  maxFileBytes: 300 * 1024 * 1024, // one input file
  maxTotalBytes: 500 * 1024 * 1024, // all files of one merge
  warnBytes: 100 * 1024 * 1024, // "this may be slow" notice
  maxSplitFiles: 500,
  maxImagePixels: 40_000_000, // larger images are left as they are
  maxContentBytes: 100 * 1024 * 1024, // one page's content, unpacked, that a split reads
  maxContentTotalBytes: 1000 * 1024 * 1024, // all content one split reads, unpacked
};

const MB = 1024 * 1024;

export function checkSizes(sizes, limits = LIMITS) {
  const total = sizes.reduce((a, b) => a + b, 0);
  if (sizes.some((s) => s > limits.maxFileBytes)) return { error: "tooLarge", max: limits.maxFileBytes / MB };
  if (total > limits.maxTotalBytes) return { error: "totalTooLarge", max: limits.maxTotalBytes / MB };
  return { warn: total > limits.warnBytes };
}
