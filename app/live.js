// Text that is written again when the language changes.
// The makers must not hold files, documents or byte arrays: only strings and numbers.

export function liveText() {
  const entries = new Map(); // element -> function that makes its text

  /** Forget elements that are no longer on the page. */
  const prune = () => {
    for (const node of entries.keys()) if (!node.isConnected) entries.delete(node);
  };

  return {
    say(node, make) {
      entries.set(node, make);
      node.textContent = make();
      return node;
    },
    forget(node) {
      entries.delete(node);
      node.textContent = "";
    },
    prune,
    refresh() {
      prune();
      for (const [node, make] of entries) node.textContent = make();
    },
    get size() {
      return entries.size;
    },
  };
}

/** The parts of a file that its description needs, copied out of it. */
export function fileFacts({ name, bytes, pages }) {
  return { name, size: bytes.length, pages };
}
