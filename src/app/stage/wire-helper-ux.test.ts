// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { validateReactions } from "../../config/validators/reactions/reactions";
import type { HelperServerFrame, HelperStatusFrame } from "../../contract/helper-events";
import { type HelperSnapshot, viewOf } from "../../features/helper-ux/dispatcher/store";
import type { WebSocketClientState } from "../../io/chat/websocket/websocket-client";
import { type HelperUxWiring, overlayStateKey, wireHelperUx } from "./wire-helper-ux";

const reactions = validateReactions("reactions.json", {
  version: 1,
  zones: [{ id: "head", shapes: [{ type: "circle", at: "head", r: 0.1 }] }],
  rules: [{ id: "tap.head", when: { trigger: "tap" }, do: { emotion: { id: "happy" } } }],
});

const status = (over: Partial<HelperStatusFrame> = {}): HelperStatusFrame => ({
  type: "helper.status",
  seq: 1,
  state: "idle",
  context: null,
  since: 0,
  turn_active: false,
  pending: 0,
  panic: false,
  hub: true,
  offline_reason: null,
  ...over,
});

const log = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };

function harness(): {
  wiring: HelperUxWiring;
  len: (frame: HelperServerFrame) => void;
  state: (s: WebSocketClientState) => void;
} {
  let lenCb: ((f: HelperServerFrame) => void) | undefined;
  let stateCb: ((s: WebSocketClientState) => void) | undefined;
  const root = document.createElement("div");
  const wiring = wireHelperUx({
    root,
    config: {
      get: () => ({ reactions }) as never,
      subscribe: () => () => {},
    } as never,
    renderer: {
      getZoneAnchors: () => null,
      getSilhouetteBounds: () => null,
      showFace: () => ({ release: () => {} }) as never,
      playMotion: () => undefined as never,
      getCurrentMotion: () => null,
      onTick: () => () => {},
      onMotionChange: () => () => {},
    },
    socket: {
      onHelper: (cb: (f: HelperServerFrame) => void) => {
        lenCb = cb;
        return () => {};
      },
      onTurnEnd: () => () => {},
      onState: (cb: (s: WebSocketClientState) => void) => {
        stateCb = cb;
        return () => {};
      },
    } as never,
    hitTest: { holdCapture: () => () => {} },
    speech: { beginSpeech: () => {}, pushSpeech: () => {}, endSpeech: () => {} },
    host: { stopTurn: () => {}, startRest: () => {} },
    log,
    now: () => 1000,
  });
  return {
    wiring,
    len: (frame) => lenCb?.(frame),
    state: (s) => stateCb?.(s),
  };
}

describe("wireHelperUx — BUG-LUX-09 gateway restart", () => {
  let wiring: HelperUxWiring | null = null;
  afterEach(() => {
    wiring?.dispose();
    wiring = null;
  });

  it("after a gateway restart the low-seq snapshot replaces the offline bubble", () => {
    const h = harness();
    wiring = h.wiring;
    h.len(status({ seq: 1076, state: "reading" }));
    expect(h.wiring.store.get().status?.state).toBe("reading");
    // gateway restarted: socket drops, then reconnects and sends its snapshot with seq 1
    h.state({ kind: "reconnecting", delay_ms: 500 });
    expect(h.wiring.store.get().status?.state).toBe("offline");
    h.state({ kind: "ready", chat_id: "yui-test", base_url: "ws://gw" });
    h.len(status({ seq: 1, state: "idle", hub: true }));
    const view = viewOf(h.wiring.store.get());
    expect(view?.state).toBe("idle");
    expect(view?.offline).toBe(false);
  });
});

describe("wireHelperUx — overlayStateKey", () => {
  const snapshot = (
    st: HelperStatusFrame,
    pending: HelperSnapshot["pending"] = [],
    expired = false,
  ) =>
    ({
      known: true,
      status: st,
      pending,
      expired: expired ? { action_id: "x", until: 5 } : null,
      lastResult: null,
    }) as HelperSnapshot;

  it("ignores status heartbeats but changes on panic, pending and expired", () => {
    const base = snapshot(status({ seq: 1, state: "idle" }));
    const heartbeat = snapshot(status({ seq: 2, state: "idle" }));
    const otherState = snapshot(status({ seq: 3, state: "reading" }));
    expect(overlayStateKey(heartbeat)).toBe(overlayStateKey(base));
    expect(overlayStateKey(otherState)).toBe(overlayStateKey(base));
    expect(overlayStateKey(snapshot(status({ seq: 4, state: "idle", panic: true })))).not.toBe(
      overlayStateKey(base),
    );
    const item = {
      action_id: "a",
      what: "Записать",
      where: [],
      risk: "L2" as const,
      risk_text: "вне рабочей папки",
      expires_at: 1000,
    };
    expect(overlayStateKey(snapshot(status(), [item]))).not.toBe(overlayStateKey(base));
    expect(overlayStateKey(snapshot(status(), [], true))).not.toBe(overlayStateKey(base));
  });
});
