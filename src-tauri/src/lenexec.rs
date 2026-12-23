//! Native bridge to LenExec (Len UX): the L2 confirmation and the STOP switch.
//!
//! The webview never talks to LenExec: LenExec answers 403 to any request that carries an
//! `Origin`, and the keys must stay out of the JS bundle, localStorage, logs and the LLM. These
//! commands read the keys from the Windows Credential Manager (generic credential
//! `yui.lenexec`, blob = JSON `{"token": "...", "owner": "..."}`), call 127.0.0.1:8651 without an
//! `Origin` header and hand back only a status code and a fixed error code.
//!
//! NOTE: written without a Rust toolchain in the authoring container; it has not been compiled.

use serde::{Deserialize, Serialize};

const LENEXEC_BASE: &str = "http://127.0.0.1:8651";
const CREDENTIAL_TARGET: &str = "yui.lenexec";
const TOKEN_HEADER: &str = "X-Len-Token";
const OWNER_HEADER: &str = "X-Len-Owner";

#[derive(Deserialize)]
struct Keys {
    token: String,
    #[serde(default)]
    owner: String,
}

/// What the webview gets back: never a key, never LenExec's free text.
#[derive(Serialize, Debug, PartialEq, Eq)]
pub struct LenExecReply {
    pub ok: bool,
    pub status: u16,
    /// `forbidden` | `unauthorized` | `not_found` | `rejected` | `unreachable` | `no_credentials` | `bad_request`
    pub error: Option<&'static str>,
}

impl LenExecReply {
    fn err(status: u16, error: &'static str) -> Self {
        Self {
            ok: false,
            status,
            error: Some(error),
        }
    }
}

/// `action_id` is a LenExec-minted id: ≤ 128 chars of `[A-Za-z0-9_-]`.
pub fn valid_action_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 128
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
}

/// The fixed decision enum the L2 card can send.
pub fn valid_decision(decision: &str) -> bool {
    matches!(decision, "allow" | "allow_turn" | "deny")
}

fn status_error(status: u16) -> Option<&'static str> {
    match status {
        200..=299 => None,
        401 => Some("unauthorized"),
        403 => Some("forbidden"),
        404 => Some("not_found"),
        _ => Some("rejected"),
    }
}

fn parse_keys(blob: &[u8]) -> Option<Keys> {
    // `cmdkey`/the Credential Manager UI store secrets as UTF-16LE; a script may store UTF-8.
    if let Ok(text) = std::str::from_utf8(blob) {
        if let Ok(keys) = serde_json::from_str::<Keys>(text.trim_matches('\u{0}')) {
            return Some(keys);
        }
    }
    if blob.len() % 2 == 0 {
        let units: Vec<u16> = blob
            .chunks_exact(2)
            .map(|b| u16::from_le_bytes([b[0], b[1]]))
            .collect();
        if let Ok(text) = String::from_utf16(&units) {
            return serde_json::from_str::<Keys>(text.trim_matches('\u{0}')).ok();
        }
    }
    None
}

#[cfg(windows)]
fn read_keys() -> Option<Keys> {
    use windows::core::PCWSTR;
    use windows::Win32::Security::Credentials::{
        CredFree, CredReadW, CREDENTIALW, CRED_TYPE_GENERIC,
    };

    let target: Vec<u16> = CREDENTIAL_TARGET
        .encode_utf16()
        .chain(std::iter::once(0))
        .collect();
    let mut cred: *mut CREDENTIALW = std::ptr::null_mut();
    // SAFETY: `target` is NUL-terminated and outlives the call; on success `cred` points to a
    // credential the API allocated, copied out below and released with CredFree.
    unsafe {
        CredReadW(PCWSTR(target.as_ptr()), CRED_TYPE_GENERIC, None, &mut cred).ok()?;
        let c = &*cred;
        let blob = if c.CredentialBlob.is_null() {
            Vec::new()
        } else {
            std::slice::from_raw_parts(c.CredentialBlob, c.CredentialBlobSize as usize).to_vec()
        };
        CredFree(cred as *const _);
        parse_keys(&blob)
    }
}

#[cfg(not(windows))]
fn read_keys() -> Option<Keys> {
    None
}

async fn post(path: &str, body: serde_json::Value, owner: bool) -> LenExecReply {
    let Some(keys) = read_keys() else {
        return LenExecReply::err(0, "no_credentials");
    };
    if keys.token.is_empty() || (owner && keys.owner.is_empty()) {
        return LenExecReply::err(0, "no_credentials");
    }
    // No `.header("Origin", ..)`: reqwest sends none, which is what LenExec requires.
    let client = match reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(5))
        .build()
    {
        Ok(c) => c,
        Err(_) => return LenExecReply::err(0, "unreachable"),
    };
    let mut req = client
        .post(format!("{LENEXEC_BASE}{path}"))
        .header(TOKEN_HEADER, keys.token);
    if owner {
        req = req.header(OWNER_HEADER, keys.owner);
    }
    match req.json(&body).send().await {
        Ok(res) => {
            let status = res.status().as_u16();
            // Only the status is read: LenExec's `ok:false` + 200 (already handled, expired) is a rejection too.
            let ok_field = res
                .json::<serde_json::Value>()
                .await
                .ok()
                .and_then(|v| v.get("ok").and_then(|o| o.as_bool()))
                .unwrap_or(true);
            match status_error(status) {
                None if ok_field => LenExecReply {
                    ok: true,
                    status,
                    error: None,
                },
                None => LenExecReply::err(status, "rejected"),
                Some(e) => LenExecReply::err(status, e),
            }
        }
        Err(_) => LenExecReply::err(0, "unreachable"),
    }
}

/// L2 decision from the card: `POST /confirm {action_id, decision, confirmed_by:"yui"}` (token + owner).
#[tauri::command]
pub async fn lenexec_confirm(action_id: String, decision: String) -> LenExecReply {
    if !valid_action_id(&action_id) || !valid_decision(&decision) {
        return LenExecReply::err(0, "bad_request");
    }
    post(
        "/confirm",
        serde_json::json!({ "action_id": action_id, "decision": decision, "confirmed_by": "yui" }),
        true,
    )
    .await
}

/// STOP: `on = true` needs the token only; «Вернуть руки» (`on = false`) needs the owner key.
#[tauri::command]
pub async fn lenexec_panic(on: bool) -> LenExecReply {
    post("/panic", serde_json::json!({ "on": on }), !on).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn action_id_rules() {
        assert!(valid_action_id("a1_B-2"));
        assert!(!valid_action_id(""));
        assert!(!valid_action_id("a b"));
        assert!(!valid_action_id("../x"));
        assert!(!valid_action_id(&"a".repeat(129)));
        assert!(valid_action_id(&"a".repeat(128)));
    }

    #[test]
    fn decision_enum() {
        assert!(valid_decision("allow") && valid_decision("allow_turn") && valid_decision("deny"));
        assert!(!valid_decision("ALLOW") && !valid_decision("") && !valid_decision("allow;deny"));
    }

    #[test]
    fn status_mapping() {
        assert_eq!(status_error(200), None);
        assert_eq!(status_error(403), Some("forbidden"));
        assert_eq!(status_error(401), Some("unauthorized"));
        assert_eq!(status_error(500), Some("rejected"));
    }

    #[test]
    fn parses_utf8_and_utf16_blobs() {
        let json = r#"{"token":"t","owner":"o"}"#;
        assert!(parse_keys(json.as_bytes()).is_some_and(|k| k.token == "t" && k.owner == "o"));
        let utf16: Vec<u8> = json.encode_utf16().flat_map(|u| u.to_le_bytes()).collect();
        assert!(parse_keys(&utf16).is_some_and(|k| k.owner == "o"));
        assert!(parse_keys(b"not json").is_none());
    }
}
