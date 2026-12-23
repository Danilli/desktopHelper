//! Ordering an app window to the front of the z-order without activating it.
//!
//! The Len UX overlay (L2 card + STOP plank) is always-on-top, but so is the pet window: a tap,
//! a hotkey or a tray press can activate the pet and raise it above the overlay inside the topmost
//! band, so the avatar covers the card's buttons. The overlay re-asserts its place above the pet
//! with `window_order_front` (always-on-top, no focus).

use tauri::{AppHandle, Runtime};
#[cfg(any(target_os = "macos", target_os = "windows"))]
use tauri::{Manager, WebviewWindow};

/// Orders `label`'s window to the front without activating it.
#[tauri::command]
pub fn window_order_front<R: Runtime>(app: AppHandle<R>, label: String) -> Result<(), String> {
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    {
        let window = app
            .get_webview_window(&label)
            .ok_or_else(|| format!("no window {label}"))?;
        order_front(&window, true)
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = (app, label);
        Ok(())
    }
}

/// Orders the window to the front without activating it. `topmost` keeps it in the always-on-top
/// band (the overlay); `false` puts it above normal windows only (the Threads window).
#[cfg(any(target_os = "macos", target_os = "windows"))]
pub(crate) fn order_front<R: Runtime>(
    window: &WebviewWindow<R>,
    topmost: bool,
) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let _ = topmost;
        crate::threads_window::with_ns_window(window, |ns| {
            ns.orderFrontRegardless();
            Ok(())
        })
    }
    #[cfg(target_os = "windows")]
    {
        use windows::Win32::{
            Foundation::HWND,
            UI::WindowsAndMessaging::{
                SetWindowPos, ShowWindow, HWND_TOP, HWND_TOPMOST, SWP_NOACTIVATE, SWP_NOMOVE,
                SWP_NOSIZE, SW_SHOWNOACTIVATE,
            },
        };

        let hwnd = HWND(window.hwnd().map_err(|e| e.to_string())?.0);
        // SAFETY: `hwnd` is the live top-level window of `window`.
        unsafe {
            let _ = ShowWindow(hwnd, SW_SHOWNOACTIVATE);
            SetWindowPos(
                hwnd,
                Some(if topmost { HWND_TOPMOST } else { HWND_TOP }),
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
            )
            .map_err(|e| e.to_string())
        }
    }
}
