/** Helper UX frames on the YUI push socket (see events.schema.json for the wire contract).
 *
 *  Client → gateway:  helper.confirm, helper.panic
 *  Gateway → client:  helper.status, helper.pending, helper.thought, helper.result
 *
 *  The client declares "helper" in `hello.accepts`; a gateway never sends helper.* to a client that
 *  did not. Base frames (ready/render/turn_end/...) keep their shapes.
 *
 *  Compatibility: a gateway that predates the helper namespace still sends the same frames named
 *  `len.*`, and the client still declares `len` beside `helper` in `hello.accepts`. Every received
 *  frame type goes through `canonicalHelperFrameType`, so the rest of the client sees one name.
 */

/** Frame families declared in `hello.accepts` for this contract: helper, plus the legacy `len`
 *  alias a gateway that predates the helper namespace still speaks. */
export const HELPER_ACCEPTED_FAMILIES = ["helper", "len"] as const;

/** Canonical helper.* type of a received frame type: the legacy `len.*` alias maps onto its
 *  helper.* name; every other type passes through untouched. */
export function canonicalHelperFrameType(type: string): string {
  return type.startsWith("len.") ? `helper.${type.slice("len.".length)}` : type;
}

/** Every status the bubble can show. `speaking`/`listening` are reserved and never arrive. */
export type HelperState =
  | "idle"
  | "thinking"
  | "reading"
  | "typing"
  | "running"
  | "waiting_confirmation"
  | "success"
  | "error"
  | "stopped"
  | "offline"
  | "speaking"
  | "listening";

export interface HelperStatusFrame {
  type: "helper.status";
  /** Gateway counter, unique within one gateway run: a lower or equal seq from the same epoch is
   *  stale and dropped; after a reconnect (a restarted gateway may count from 1 again) the first
   *  status sets the new base. */
  seq: number;
  state: HelperState;
  /** Bubble line 2, already human, ≤ 60 chars. null — no second line. */
  context: string | null;
  /** epoch ms the state was entered (the counter and the 120/600 s thresholds count from here). */
  since: number;
  turn_active: boolean;
  pending: number;
  panic: boolean;
  hub: boolean;
  offline_reason: "hub" | "lenexec" | null;
  updated_at?: number;
}

export interface HelperPendingItem {
  action_id: string;
  what: string;
  where?: string[];
  risk: "L1" | "L2" | "L3";
  /** Card word for the risk: «вне рабочей папки» / «удаление» / «запуск программы». */
  risk_text?: string;
  /** epoch ms; the card timer counts down to this. */
  expires_at: number;
}

export interface HelperPendingFrame {
  type: "helper.pending";
  /** HelperExec order, oldest first. The card shows items[0] and «1 из items.length». */
  items: HelperPendingItem[];
}

export interface HelperThoughtFrame {
  type: "helper.thought";
  id: string;
  /** Ready cloud text: first person, ≤ 60 chars, already truncated by HelperHub. */
  text: string;
  /** Full text before truncation, for the hover tooltip. */
  full?: string;
  kind: "tool" | "idle";
  tool?: string;
  ts: number;
}

export interface HelperResultFrame {
  type: "helper.result";
  req_id: string;
  ok: boolean;
  error?: string | null;
  action_id?: string;
  status?: "confirmed" | "denied" | "expired" | "error" | string;
}

export interface HelperConfirmFrame {
  type: "helper.confirm";
  req_id: string;
  action_id: string;
  decision: "allow" | "allow_turn" | "deny";
}

export interface HelperPanicFrame {
  type: "helper.panic";
  req_id: string;
  /** true — СТОП (token level); false — «Вернуть руки» (owner level, YUI only). */
  on: boolean;
}

export type HelperClientFrame = HelperConfirmFrame | HelperPanicFrame;
export type HelperServerFrame =
  | HelperStatusFrame
  | HelperPendingFrame
  | HelperThoughtFrame
  | HelperResultFrame;

/** Gateway-side state computed from HelperHub (agent state) + HelperExec /status (pending, panic). */
export interface HelperSnapshot {
  agent: { state: HelperState; context: string | null; since: number; turn_active: boolean };
  pending: HelperPendingItem[];
  panic: boolean;
  hub: boolean;
}
