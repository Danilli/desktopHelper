// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { overSelectors } from "./over-selectors";

function box(left: number, top: number, width: number, height: number): HTMLElement {
  const el = document.createElement("div");
  el.getBoundingClientRect = () =>
    ({ left, top, width, height, right: left + width, bottom: top + height }) as DOMRect;
  return el;
}

describe("overSelectors", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("matches a point inside any element of the list, with and without margin", () => {
    const root = document.createElement("div");
    const a = box(10, 10, 20, 20);
    const b = box(100, 100, 20, 20);
    root.append(a, b);
    document.body.append(root);
    expect(overSelectors(root, [".missing"], 15, 15, 0)).toBe(false);
    expect(overSelectors(root, [".a", ".b"], 15, 15, 0)).toBe(false); // classes not set yet
    a.className = "a";
    b.className = "b";
    expect(overSelectors(root, [".a", ".b"], 15, 15, 0)).toBe(true);
    expect(overSelectors(root, [".a", ".b"], 110, 110, 0)).toBe(true);
    expect(overSelectors(root, [".a", ".b"], 45, 15, 0)).toBe(false);
    expect(overSelectors(root, [".a", ".b"], 45, 15, 20)).toBe(true); // within margin
  });

  it("no selectors never matches", () => {
    const root = document.createElement("div");
    expect(overSelectors(root, [], 0, 0, 100)).toBe(false);
  });
});
