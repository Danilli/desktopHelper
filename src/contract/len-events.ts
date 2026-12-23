/** Len UX frames on the YUI push socket (see events.schema.json for the wire contract).
 *
 *  Client → gateway:  len.confirm, len.panic
 *  Gateway → client:  len.status, len.pending, len.thought, len.result
 *
 *  The client declares "len" in `hello.accepts`; a gateway never sends len.* to a client that
 *  did not. Base frames (ready/render/turn_end/...) keep their shapes.
 */

/** Every status the bubble can show. `speaking`/`listening` are reserved and never arrive. */
export type LenState =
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

export interface LenStatusFrame {
  type: "len.status";
  /** Gateway counter, unique within one gateway run: a lower or equal seq from the same epoch is
   *  stale and dropped; after a reconnect (a restarted gateway may count from 1 again) the first
   *  status sets the new base. */
  seq: number;
  state: LenState;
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

export interface LenPendingItem {
  action_id: string;
  what: string;
  where?: string[];
  risk: "L1" | "L2" | "L3";
  /** Card word for the risk: «вне рабочей папки» / «удаление» / «запуск программы». */
  risk_text?: string;
  /** epoch ms; the card timer counts down to this. */
  expires_at: number;
}

export interface LenPendingFrame {
  type: "len.pending";
  /** LenExec order, oldest first. The card shows items[0] and «1 из items.length». */
  items: LenPendingItem[];
}

export interface LenThoughtFrame {
  type: "len.thought";
  id: string;
  /** Ready cloud text: first person, ≤ 60 chars, already truncated by LenHub. */
  text: string;
  /** Full text before truncation, for the hover tooltip. */
  full?: string;
  kind: "tool" | "idle";
  tool?: string;
  ts: number;
}

export interface LenResultFrame {
  type: "len.result";
  req_id: string;
  ok: boolean;
  error?: string | null;
  action_id?: string;
  status?: "confirmed" | "denied" | "expired" | "error" | string;
  /** Stable per-chat result id (GR-P0-7 R3): a replay with an already applied id is dropped.
   *  Absent on a gateway that predates it — the client then takes every result as before. */
  result_id?: string;
}

/** The client's resume block in `hello` (GR-P0-7 R3): the last len.status seq and the result ids
 *  it already applied, so a replayed `len.result` is skipped. Both fields are optional on the wire. */
export interface LenHelloResume {
  len_seq: number;
  /** The most recent applied result ids, oldest first, at most 64. */
  seen_results: string[];
}

export interface LenConfirmFrame {
  type: "len.confirm";
  req_id: string;
  action_id: string;
  decision: "allow" | "allow_turn" | "deny";
}

export interface LenPanicFrame {
  type: "len.panic";
  req_id: string;
  /** true — СТОП (token level); false — «Вернуть руки» (owner level, YUI only). */
  on: boolean;
}

export type LenClientFrame = LenConfirmFrame | LenPanicFrame;
export type LenServerFrame = LenStatusFrame | LenPendingFrame | LenThoughtFrame | LenResultFrame;

/** Gateway-side state computed from LenHub (agent state) + LenExec /status (pending, panic). */
export interface LenSnapshot {
  agent: { state: LenState; context: string | null; since: number; turn_active: boolean };
  pending: LenPendingItem[];
  panic: boolean;
  hub: boolean;
}
