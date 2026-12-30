/** The one producer-aware reading of a tier-2 envelope: its trigger family and the rules each family carries. */
import type { BusEnvelope } from "./event-bus";

export type Tier2TriggerFamily =
  | "user_turn"
  | "idle_cue"
  | "schedule_cue"
  | "screen_app_switched"
  | "screen_long_session"
  | "touch"
  | "moved"
  | "fell"
  | "self_fall_dropped"
  | "first_activity"
  | "signals_timer_batch"
  | "signals_thread_reaction"
  | "signals_urgent"
  | "addressed"
  | "relation_shift"
  | "focus_ended"
  | "ui_resisted"
  | "ui_quit_cancelled"
  | "ui_control_changed";

/** What do-not-disturb does to a family: lets it through, holds it for later, or drops it for good. */
export type DndPolicy = "pass" | "hold" | "drop";

/** Waiting-list rank of a self-started candidate, highest first. */
export type WaitClass = "now" | "scheduled" | "room";

export type WaitExpiryKind = "none" | "end_of_day" | "payload_expires_at" | "relation_shift";

interface FamilyRules {
  /** The proactive gap holds it. */
  readonly paced: boolean;
  /** What do-not-disturb does to it. */
  readonly dnd: DndPolicy;
  /** It waits for the user to be present. */
  readonly waitsForPresence: boolean;
  readonly waitClass: WaitClass;
  readonly expiry: WaitExpiryKind;
  /** User activity or a gesture on her removes it from the waiting list. */
  readonly clearsOnActivity: boolean;
}

/** An envelope no family claims waits in the room, without pacing, a do-not-disturb hold, or expiry. */
const DEFAULT_FAMILY_RULES: FamilyRules = {
  paced: false,
  dnd: "pass",
  waitsForPresence: true,
  waitClass: "room",
  expiry: "none",
  clearsOnActivity: true,
};

export function familyRulesOf(family: Tier2TriggerFamily | null): FamilyRules {
  return family === null ? DEFAULT_FAMILY_RULES : FAMILY_RULES[family];
}

export const FAMILY_RULES = {
  user_turn: {
    paced: false,
    dnd: "pass",
    waitsForPresence: false,
    waitClass: "room",
    expiry: "none",
    clearsOnActivity: true,
  },
  idle_cue: {
    paced: true,
    dnd: "hold",
    waitsForPresence: true,
    waitClass: "room",
    expiry: "none",
    clearsOnActivity: true,
  },
  schedule_cue: {
    paced: true,
    dnd: "hold",
    waitsForPresence: true,
    waitClass: "scheduled",
    expiry: "payload_expires_at",
    clearsOnActivity: false,
  },
  screen_app_switched: {
    paced: true,
    dnd: "hold",
    waitsForPresence: true,
    waitClass: "room",
    expiry: "none",
    clearsOnActivity: true,
  },
  screen_long_session: {
    paced: true,
    dnd: "hold",
    waitsForPresence: true,
    waitClass: "room",
    expiry: "none",
    clearsOnActivity: true,
  },
  touch: {
    paced: false,
    dnd: "pass",
    waitsForPresence: false,
    waitClass: "now",
    expiry: "none",
    clearsOnActivity: true,
  },
  moved: {
    paced: false,
    dnd: "pass",
    waitsForPresence: false,
    waitClass: "now",
    expiry: "none",
    clearsOnActivity: true,
  },
  fell: {
    paced: false,
    dnd: "pass",
    waitsForPresence: false,
    waitClass: "now",
    expiry: "none",
    clearsOnActivity: true,
  },
  self_fall_dropped: {
    paced: false,
    dnd: "drop",
    waitsForPresence: false,
    waitClass: "now",
    expiry: "none",
    clearsOnActivity: true,
  },
  first_activity: {
    paced: false,
    dnd: "hold",
    waitsForPresence: true,
    waitClass: "now",
    expiry: "end_of_day",
    clearsOnActivity: false,
  },
  signals_timer_batch: {
    paced: true,
    dnd: "hold",
    waitsForPresence: true,
    waitClass: "room",
    expiry: "none",
    clearsOnActivity: true,
  },
  signals_thread_reaction: {
    paced: false,
    dnd: "hold",
    waitsForPresence: true,
    waitClass: "room",
    expiry: "none",
    clearsOnActivity: true,
  },
  signals_urgent: {
    paced: false,
    dnd: "hold",
    waitsForPresence: true,
    waitClass: "room",
    expiry: "none",
    clearsOnActivity: true,
  },
  addressed: {
    paced: false,
    dnd: "pass",
    waitsForPresence: false,
    waitClass: "now",
    expiry: "end_of_day",
    clearsOnActivity: false,
  },
  relation_shift: {
    paced: false,
    dnd: "hold",
    waitsForPresence: true,
    waitClass: "now",
    expiry: "relation_shift",
    clearsOnActivity: false,
  },
  focus_ended: {
    paced: false,
    dnd: "pass",
    waitsForPresence: false,
    waitClass: "room",
    expiry: "none",
    clearsOnActivity: true,
  },
  ui_resisted: {
    paced: false,
    dnd: "pass",
    waitsForPresence: false,
    waitClass: "now",
    expiry: "none",
    clearsOnActivity: false,
  },
  ui_quit_cancelled: {
    paced: false,
    dnd: "pass",
    waitsForPresence: false,
    waitClass: "now",
    expiry: "none",
    clearsOnActivity: false,
  },
  ui_control_changed: {
    paced: false,
    dnd: "pass",
    waitsForPresence: false,
    waitClass: "now",
    expiry: "none",
    clearsOnActivity: false,
  },
} satisfies Record<Tier2TriggerFamily, FamilyRules>;

/**
 * Reads the family from the producer and the event family, never the bare event name: an idle cue
 * id can equal a gesture name, and `proactive.*` is an idle cue from timer_scheduler but a gesture
 * reaction from os_event_watcher. Null for an event no tier-2 turn carries.
 */
export function resolveTriggerFamily(
  env: Pick<BusEnvelope, "source" | "event_name" | "payload">,
): Tier2TriggerFamily | null {
  const n = env.event_name;
  if (n === "user.text_submitted" || n === "user.voice_segment_ready") return "user_turn";
  if (n.startsWith("time_milestone.")) return "first_activity";
  if (n.startsWith("schedule.")) return "schedule_cue";
  if (n.startsWith("addressed.")) return "addressed";
  if (n.startsWith("relation.")) return "relation_shift";
  if (n.startsWith("focus.")) return "focus_ended";
  if (n.startsWith("signals.")) {
    if (env.source === "urgent_signal_source") return "signals_urgent";
    return env.source === "os_event_watcher" ? "signals_thread_reaction" : "signals_timer_batch";
  }
  if (n.startsWith("proactive.")) {
    if (env.source === "os_event_watcher") {
      if (n === "proactive.ui_resisted") return "ui_resisted";
      if (n === "proactive.ui_quit_cancelled") return "ui_quit_cancelled";
      if (n === "proactive.ui_control_changed") return "ui_control_changed";
      if (n === "proactive.dropped") {
        return env.payload?.by_user === false ? "self_fall_dropped" : "fell";
      }
      if (n === "proactive.window_sit" || n === "proactive.peek" || n === "proactive.drag_held") {
        return "moved";
      }
      if (
        n === "proactive.tap_bored" ||
        n === "proactive.head_pat" ||
        n.startsWith("proactive.touch_")
      ) {
        return "touch";
      }
      return "idle_cue";
    }
    if (env.source === "screen_watcher") {
      if (n === "proactive.screen_long_session") return "screen_long_session";
      if (n === "proactive.screen_app_switched") return "screen_app_switched";
    }
    return "idle_cue";
  }
  return null;
}
