/**
 * The merge list is drawn again after every change, which would drop the keyboard
 * focus. This says where it goes instead: to the same button on the file that moved,
 * or to the nearest button that still works. `count` is the number of files after
 * the change. Null means the list is empty.
 */
export function focusAfter(action, index, count) {
  if (count < 1) return null;
  if (action === "remove") return { index: Math.min(index, count - 1), key: "remove" };
  const to = Math.min(Math.max(action === "moveUp" ? index - 1 : index + 1, 0), count - 1);
  // At either end of the list the pressed button is disabled; the other one works.
  if (count > 1 && action === "moveUp" && to === 0) return { index: to, key: "moveDown" };
  if (count > 1 && action === "moveDown" && to === count - 1) return { index: to, key: "moveUp" };
  return { index: to, key: count > 1 ? action : "remove" };
}
