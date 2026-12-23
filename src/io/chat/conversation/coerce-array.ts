/**
 * Coerces a stored value into a list of a shape: a non-array is empty, and every element
 * `coerceItem` accepts is kept in order.
 */
export function coerceArray<T>(v: unknown, coerceItem: (item: unknown) => T | null): T[] {
  if (!Array.isArray(v)) return [];
  const out: T[] = [];
  for (const item of v) {
    const coerced = coerceItem(item);
    if (coerced !== null) out.push(coerced);
  }
  return out;
}
