import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  listen: vi.fn(),
}));

vi.mock("@tauri-apps/api/event", () => ({ listen: mocks.listen }));

import { listenDancesHide } from "./dances-hide";

describe("listenDancesHide (BUG-133-01)", () => {
  beforeEach(() => {
    mocks.listen.mockReset();
  });

  it("subscribes to dances:hide and invokes the hide callback", async () => {
    const handlers: Array<() => void> = [];
    const unlisten = vi.fn();
    mocks.listen.mockImplementation((event: string, cb: () => void) => {
      expect(event).toBe("dances:hide");
      handlers.push(cb);
      return Promise.resolve(unlisten);
    });
    const hide = vi.fn();
    const off = await listenDancesHide(hide);
    expect(handlers).toHaveLength(1);
    handlers[0]!();
    expect(hide).toHaveBeenCalledTimes(1);
    off();
    expect(unlisten).toHaveBeenCalledTimes(1);
  });
});
