import { describe, expect, it } from "vitest";
import viteConfig from "../vite.config";

describe("Vite development configuration", () => {
  it("does not watch Rust build output or Tauri's gen folder", async () => {
    const config =
      typeof viteConfig === "function"
        ? await viteConfig({ command: "serve", mode: "development" })
        : viteConfig;

    const ignored = config.server?.watch?.ignored;

    expect(ignored).toEqual(expect.arrayContaining(["**/target/**", "**/src-tauri/gen/**"]));
  });

  it("defines a non-empty __YUI_BUILD_ID__ string (DOC-04)", async () => {
    const config =
      typeof viteConfig === "function"
        ? await viteConfig({ command: "build", mode: "production" })
        : viteConfig;

    const raw = (config.define as Record<string, unknown> | undefined)?.__YUI_BUILD_ID__;
    expect(typeof raw).toBe("string");
    expect((JSON.parse(String(raw)) as string).length).toBeGreaterThan(0);
  });
});
