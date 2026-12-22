/** The hit check over DOM targets that the pet window and the Character menu window share. */

/** Whether the point (window-local CSS px) lies within `margin` of an element under `root` that one of `selectors` matches. */
export function overSelectors(
  root: ParentNode,
  selectors: readonly string[],
  x: number,
  y: number,
  margin: number,
): boolean {
  if (selectors.length === 0) return false;
  // One combined query instead of one per selector: this runs on every cursor sample (~30 Hz in
  // passthrough), so N separate querySelectorAll calls meant N DOM walks per sample.
  for (const el of root.querySelectorAll(selectors.join(","))) {
    const r = el.getBoundingClientRect();
    if (
      x >= r.left - margin &&
      x <= r.right + margin &&
      y >= r.top - margin &&
      y <= r.bottom + margin
    ) {
      return true;
    }
  }
  return false;
}
