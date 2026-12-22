/**
 * Len UX: the two native commands that talk to LenExec (spec D7). The keys (token, owner) live in
 * the Windows Credential Manager and are read by the Rust side only; the webview sends an
 * action id and a decision, and gets back a status and a fixed error code, never a key.
 */
import { invoke } from "@tauri-apps/api/core";

export type LenExecErrorCode =
  | "forbidden"
  | "unauthorized"
  | "not_found"
  | "rejected"
  | "unreachable"
  | "no_credentials"
  | "bad_request";

export interface LenExecReply {
  ok: boolean;
  status: number;
  error: LenExecErrorCode | null;
}

export type LenDecision = "allow" | "allow_turn" | "deny";

export function lenexecConfirm(actionId: string, decision: LenDecision): Promise<LenExecReply> {
  return invoke<LenExecReply>("lenexec_confirm", { actionId, decision });
}

/** `on = true` — STOP (token level). `on = false` — «Вернуть руки» (owner level). */
export function lenexecPanic(on: boolean): Promise<LenExecReply> {
  return invoke<LenExecReply>("lenexec_panic", { on });
}

/** Inline text for the card / plank error line. */
export function lenexecErrorText(error: LenExecErrorCode | string | null | undefined): string {
  switch (error) {
    case "forbidden":
      return "Нет прав: нужен ключ owner.";
    case "unauthorized":
      return "LenExec не принял ключ.";
    case "not_found":
      return "Запрос уже недействителен.";
    case "unreachable":
      return "LenExec недоступен.";
    case "no_credentials":
      return "Ключи не найдены в диспетчере учётных данных.";
    case "bad_request":
      return "Некорректный запрос.";
    default:
      return "LenExec отклонил запрос.";
  }
}
