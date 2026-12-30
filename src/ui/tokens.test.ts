// The token contract covers bundled type, surface roles, and both themes.

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const TOKENS = ["src/ui/tokens.css", "src/styles.css"].map((p) => readFileSync(p, "utf8"));
const tokensCss = TOKENS[0];
const stylesCss = TOKENS[1];

function cssFilesUnder(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      return path === join("src", "ui", "mocks") ? [] : cssFilesUnder(path);
    }
    return entry.name.endsWith(".css") ? [path] : [];
  });
}

// The len-ux layer palette is its own fixed colour set, not theme tokens.
const COLOUR_ALLOWLIST = new Set([join("src", "features", "len-ux", "ui", "len-layers.css")]);

// Comments and url(...) may hold a # that is not a colour (issue numbers, fragment links).
function stripCommentsAndUrls(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, "").replace(/url\([^)]*\)/g, "");
}

describe("redesign foundation tokens", () => {
  it("declares the font, type-scale, shape, panel-surface, and control tokens", () => {
    for (const name of [
      "--yui-font",
      "--yui-accent-ink",
      "--yui-avatar-l",
      "--yui-avatar-c",
      "--yui-fs-caption",
      "--yui-fs-sub",
      "--yui-fs-body",
      "--yui-fs-head",
      "--yui-fs-title",
      "--yui-fs-speech",
      "--yui-radius-group",
      "--yui-radius-control",
      "--yui-radius-pill",
      "--yui-panel-bg",
      "--yui-group-bg",
      "--yui-hover",
      "--yui-selected",
      "--yui-field",
      "--yui-track",
      "--yui-knob",
      "--yui-knob-shadow",
    ]) {
      expect(tokensCss).toContain(name);
    }
  });

  it("declares --yui-radius-composer at 20px", () => {
    expect(tokensCss).toContain("--yui-radius-composer: 20px;");
  });

  it("leaves no literal colour outside the theme tokens", () => {
    const offenders = cssFilesUnder("src")
      .filter((path) => path !== join("src", "ui", "tokens.css") && !COLOUR_ALLOWLIST.has(path))
      .flatMap((path) =>
        stripCommentsAndUrls(readFileSync(path, "utf8"))
          .split("\n")
          .filter(
            (line) =>
              line.includes("%23") ||
              /#[0-9a-fA-F]{3,8}\b/.test(line) ||
              (line.includes("oklch(") && !/^\s*(?:-webkit-)?mask-image:/.test(line)),
          )
          .map((line) => `${path}: ${line.trim()}`),
      );
    expect(offenders).toEqual([]);
  });

  it("bundles Pretendard JP and declares each theme color scheme", () => {
    const [dawn, hearth] = tokensCss.split(':root[data-theme="hearth"]');
    expect(dawn).toContain("color-scheme: light;");
    expect(hearth).toContain("color-scheme: dark;");
    expect(stylesCss).toContain('url("/fonts/PretendardJPVariable.woff2")');
    expect(existsSync("public/fonts/PretendardJPVariable.woff2")).toBe(true);
  });

  it("mirrors the DESIGN frontmatter colours in each theme", () => {
    const frontmatter = readFileSync("DESIGN.md", "utf8").split("---")[1];
    const [dawn, hearth] = tokensCss.split(':root[data-theme="hearth"]');
    for (const [section, block] of [
      ["colors", dawn],
      ["colors_hearth", hearth],
    ]) {
      const values = frontmatter.split(`${section}:\n`)[1].split(/\n[^ ]/)[0];
      for (const match of values.matchAll(/^ {2}([a-z-]+): "([^"]+)"/gm)) {
        expect(block).toContain(`--yui-${match[1]}: ${match[2]};`);
      }
    }
  });

  it("declares every Dawn colour token in Hearth", () => {
    const [dawn, hearth = ""] = tokensCss.split(':root[data-theme="hearth"]');
    const hearthNames = [...hearth.matchAll(/(--yui-[a-z-]+):/g)].map((match) => match[1]);
    for (const match of dawn.matchAll(/(--yui-[a-z-]+): ([^;]+);/g)) {
      if (match[2].includes("oklch(") || match[2] === "none") {
        expect(hearthNames).toContain(match[1]);
      }
    }
  });

  it("leaves no raw system-ui font stack outside the token definition", () => {
    const offenders = cssFilesUnder("src")
      .filter((path) => path !== join("src", "ui", "tokens.css"))
      .filter((path) => readFileSync(path, "utf8").includes("system-ui"));
    expect(offenders).toEqual([]);
  });
});

// WCAG contrast over a theme surface: oklch → linear sRGB, alpha-composite the scrim over a
// white or black desktop window in sRGB space (how the compositor blends it), then compare.
function oklchLinear(block: string, name: string): [number, number, number] {
  const value = block.match(new RegExp(`${name}:\\s*oklch\\(([^)]*)\\)`))?.[1];
  if (!value) throw new Error(`missing token ${name}`);
  const [L, C, h] = value.split(/[\s/]+/).map(Number) as [number, number, number];
  const a = C * Math.cos((h * Math.PI) / 180);
  const b = C * Math.sin((h * Math.PI) / 180);
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const clip = (v: number): number => Math.min(1, Math.max(0, v));
  return [
    clip(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    clip(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    clip(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s),
  ];
}
const encodeSrgb = (v: number): number =>
  v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055;
const decodeSrgb = (v: number): number => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const luminance = ([r, g, b]: [number, number, number]): number =>
  0.2126 * r + 0.7152 * g + 0.0722 * b;

describe("contrast on the Surface", () => {
  it("holds Hearth Text, Text dim and Text mute at 4.5:1 over the Scrim on white and black", () => {
    const [, hearth = ""] = tokensCss.split(':root[data-theme="hearth"]');
    const scrim = hearth.match(/--yui-scrim:\s*oklch\(([^)]*)\)/)?.[1];
    const alpha = Number(scrim?.split("/")[1] ?? 1);
    const scrimLinear = oklchLinear(hearth, "--yui-scrim").map(encodeSrgb);
    for (const ink of ["--yui-text", "--yui-text-dim", "--yui-text-mute"]) {
      const fg = luminance(oklchLinear(hearth, ink));
      for (const desktop of [1, 0]) {
        const groundLinear = scrimLinear.map((v) =>
          decodeSrgb(v * alpha + desktop * (1 - alpha)),
        ) as [number, number, number];
        const bg = luminance(groundLinear);
        const ratio = (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05);
        expect(ratio, `${ink} over Scrim on ${desktop ? "white" : "black"}`).toBeGreaterThanOrEqual(
          4.5,
        );
      }
    }
  });
});

describe("DESIGN.md component cards", () => {
  function readCards(): { heading: string; paragraph: string; spec: string; surface: string }[] {
    const lines = readFileSync("DESIGN.md", "utf8").split("\n");
    const cards: { heading: string; paragraph: string; spec: string; surface: string }[] = [];
    for (let i = lines.indexOf("## 5. Components"); i < lines.length; i++) {
      if (lines[i].startsWith("### Named Rules")) break;
      if (!lines[i].startsWith("### ")) continue;
      const end = lines.findIndex((line, j) => j > i && line.startsWith("#"));
      const body = lines.slice(i + 1, end);
      const bullet = (marker: string): string | undefined =>
        body.find((line) => line.startsWith(`- **${marker}:**`));
      const spec = bullet("Spec")?.match(/\((.+)\)/)?.[1] ?? "";
      const surface = bullet("Surface")?.match(/`(.+)`/)?.[1] ?? "";
      const paragraph = body
        .slice(
          0,
          body.findIndex((line) => line.startsWith("- ")),
        )
        .join("\n")
        .trim();
      cards.push({ heading: lines[i].slice(4), paragraph, spec, surface });
    }
    return cards;
  }

  const cards = readCards();

  it("links each card to an existing Spec file and Surface folder", () => {
    for (const { heading, spec, surface } of cards) {
      expect(existsSync(spec), `${heading}: Spec file does not exist: ${spec}`).toBe(true);
      expect(
        existsSync(surface) && statSync(surface).isDirectory(),
        `${heading}: Surface folder does not exist: ${surface}`,
      ).toBe(true);
    }
  });

  it("opens each card with the first words of its Spec file", () => {
    for (const { heading, paragraph, spec } of cards) {
      expect(paragraph.length, `${heading}: the card has no paragraph`).toBeGreaterThan(0);
      const body = readFileSync(spec, "utf8").split("\n").slice(1).join("\n").replace(/^\n+/, "");
      expect(
        body.startsWith(paragraph),
        `${heading}: the card paragraph is not the start of ${spec}`,
      ).toBe(true);
    }
  });

  it("titles each Spec file with its card heading and leaves no file without a card", () => {
    for (const { heading, spec } of cards) {
      expect(
        readFileSync(spec, "utf8").split("\n")[0],
        `${heading}: ${spec} must open with "# ${heading}"`,
      ).toBe(`# ${heading}`);
    }
    const files = readdirSync("docs/agent-guide/design")
      .filter((name) => name.endsWith(".md"))
      .sort();
    expect(files, "design files without a card").toEqual(
      cards.map((card) => card.spec.split("/").pop()).sort(),
    );
  });
});
