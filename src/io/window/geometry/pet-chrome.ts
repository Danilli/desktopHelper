/**
 * Pet window chrome (spec §2.1, AC-27): the window is larger than the 400×600 avatar stage by a
 * left gutter (the 66 px rail + gap) and a top band (the status bubble / thought cloud). The
 * stage box keeps its 400×600 size on screen: the window origin moves left/up by the same
 * amounts, so the avatar does not shift a single pixel.
 *
 * Every geometry that speaks about "the avatar box" (saved window geometry, Ctrl+wheel resize,
 * walker/climber/faller/percher, footprint origin) runs on a `stageWindow` adapter: it reads and
 * writes the stage box in screen points, adding/stripping the chrome at the window boundary.
 * The numbers are even so that ×1.25 and ×1.5 DPI scaling land on whole device pixels.
 */
import type { ScreenRect } from "../../../contract";
import type { ScreenWindow } from "./screen-geometry";

/** Chrome around the avatar stage, in CSS px (logical points). */
export const PET_CHROME = { left: 76, top: 112 } as const;

/** The stage box of a window frame (screen points). */
export function frameToStage(frame: ScreenRect): ScreenRect {
  return {
    x: frame.x + PET_CHROME.left,
    y: frame.y + PET_CHROME.top,
    width: frame.width - PET_CHROME.left,
    height: frame.height - PET_CHROME.top,
  };
}

/** The window frame that holds a stage box (screen points). */
export function stageToFrame(stage: ScreenRect): ScreenRect {
  return {
    x: stage.x - PET_CHROME.left,
    y: stage.y - PET_CHROME.top,
    width: stage.width + PET_CHROME.left,
    height: stage.height + PET_CHROME.top,
  };
}

/** The pet window as its avatar stage: `frame()` yields the stage box, `moveTo`/`setFrame` take one. */
export function stageWindow(win: ScreenWindow): ScreenWindow {
  return {
    frame: async () => frameToStage(await win.frame()),
    moveTo: (x, y) => win.moveTo(x - PET_CHROME.left, y - PET_CHROME.top),
    setFrame: (rect) => win.setFrame(stageToFrame(rect)),
  };
}
