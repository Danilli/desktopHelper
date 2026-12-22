import { describe, expect, it } from "vitest";
import { frameToStage, PET_CHROME, stageToFrame, stageWindow } from "./pet-chrome";
import type { ScreenWindow } from "./screen-geometry";

describe("pet window chrome", () => {
  it("stage box keeps its size inside the bigger window and the two conversions round-trip", () => {
    const frame = { x: 600, y: 200, width: 476, height: 712 };
    const stage = frameToStage(frame);
    expect(stage).toEqual({ x: 600 + PET_CHROME.left, y: 200 + PET_CHROME.top, width: 400, height: 600 });
    expect(stageToFrame(stage)).toEqual(frame);
  });

  it("stageWindow reads the stage box and moves it by the chrome", async () => {
    const calls: unknown[] = [];
    const win: ScreenWindow = {
      frame: async () => ({ x: 100, y: 50, width: 476, height: 712 }),
      moveTo: async (x, y) => void calls.push(["moveTo", x, y]),
      setFrame: async (r) => void calls.push(["setFrame", r]),
    };
    const staged = stageWindow(win);
    expect(await staged.frame()).toEqual({ x: 176, y: 162, width: 400, height: 600 });
    await staged.moveTo(300, 400);
    expect(calls[0]).toEqual(["moveTo", 300 - PET_CHROME.left, 400 - PET_CHROME.top]);
    await staged.setFrame({ x: 300, y: 400, width: 400, height: 600 });
    expect(calls[1]).toEqual([
      "setFrame",
      { x: 300 - PET_CHROME.left, y: 400 - PET_CHROME.top, width: 476, height: 712 },
    ]);
  });
});
