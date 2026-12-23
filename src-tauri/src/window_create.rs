//! The label policy that decides which window an app window may create.

use tauri::{utils::config::WindowConfig, WebviewUrl, WebviewWindowBuilder};

/// `WS_EX_NOACTIVATE` bit (Win32 EXSTYLE flag 0x08000000).
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
const WS_EX_NOACTIVATE: u32 = 0x0800_0000;

/// The pages that sit over another app's window and so must not take the OS foreground
/// (GR-P0-4 R3 / AC-ARCH-46): showing or re-ordering them keeps the foreground window as it was.
const NO_ACTIVATE_PAGES: [&str; 4] = [
    "len-overlay.html",
    "message.html",
    "threads.html",
    "character-menu.html",
];

/// True when `page` must be created without activation on Windows.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
pub(crate) fn no_activate_page(page: &str) -> bool {
    NO_ACTIVATE_PAGES.contains(&page)
}

/// Desired `GWL_EXSTYLE` once the no-activate bit is added; pure so it is testable without FFI.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
pub(crate) fn with_no_activate(exstyle: u32) -> u32 {
    exstyle | WS_EX_NOACTIVATE
}

/// Adds `WS_EX_NOACTIVATE` to the created window's extended style on Windows.
#[cfg(target_os = "windows")]
fn apply_no_activate<R: tauri::Runtime>(window: &tauri::WebviewWindow<R>) {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::WindowsAndMessaging::{
        GetWindowLongPtrW, SetWindowLongPtrW, GWL_EXSTYLE,
    };

    let Ok(hwnd) = window.hwnd() else { return };
    let hwnd = HWND(hwnd.0);
    // SAFETY: `hwnd` is the live top-level window of `window`; the EXSTYLE query and write are
    // valid for it. The bit is additive, so WebView2's own style bits stay untouched.
    unsafe {
        let current = GetWindowLongPtrW(hwnd, GWL_EXSTYLE) as u32;
        SetWindowLongPtrW(hwnd, GWL_EXSTYLE, with_no_activate(current) as isize);
    }
}

#[cfg(not(target_os = "windows"))]
fn apply_no_activate<R: tauri::Runtime>(_window: &tauri::WebviewWindow<R>) {}

/// The page `label` loads when `caller` may create it, else `None`.
pub fn page_for(caller: &str, label: &str) -> Option<&'static str> {
    if caller == "main" {
        return match label {
            "settings" => Some("settings.html"),
            "message" => Some("message.html"),
            "ask" => Some("ask.html"),
            "devtools" => Some("devtools.html"),
            "unified" => Some("unified.html"),
            "character-menu" => Some("character-menu.html"),
            "len-overlay" => Some("len-overlay.html"),
            "threads" => Some("threads.html"),
            "dances" => Some("dances.html"),
            _ => label
                .strip_prefix("pet-")
                .filter(|id| !id.is_empty())
                .map(|_| "index.html"),
        };
    }
    let id = caller.strip_prefix("pet-").filter(|id| !id.is_empty())?;
    if label == "dances" {
        return Some("dances.html");
    }
    [
        ("settings-", "settings.html"),
        ("message-", "message.html"),
        ("ask-", "ask.html"),
    ]
    .into_iter()
    .find_map(|(prefix, page)| (label.strip_prefix(prefix) == Some(id)).then_some(page))
}

/// True when `url` loads `page` itself, with any query after its path.
pub fn loads_page(url: &WebviewUrl, page: &str) -> bool {
    match url {
        WebviewUrl::App(path) => path
            .to_str()
            .and_then(|path| path.split('?').next())
            .is_some_and(|path| path == page),
        _ => false,
    }
}

/// Creates an app window when the caller's label may create `options.label`, loading its page.
#[tauri::command]
pub async fn create_app_window(
    window: tauri::Window,
    app: tauri::AppHandle,
    options: WindowConfig,
) -> Result<(), String> {
    let Some(page) = page_for(window.label(), &options.label) else {
        return Err(format!(
            "error: this window may not create {}",
            options.label
        ));
    };
    if !loads_page(&options.url, page) {
        return Err(format!("error: {} does not load {page}", options.label));
    }
    let window = WebviewWindowBuilder::from_config(&app, &options)
        .and_then(|builder| builder.build())
        .map_err(|error| error.to_string())?;
    if no_activate_page(page) {
        apply_no_activate(&window);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_caller_creates_only_the_windows_its_row_names() {
        for (caller, label, page) in [
            ("main", "pet-a", Some("index.html")),
            ("main", "pet-", None),
            ("main", "threads", Some("threads.html")),
            ("main", "len-overlay", Some("len-overlay.html")),
            ("main", "dances", Some("dances.html")),
            ("pet-b", "dances", Some("dances.html")),
            ("dances", "dances", None),
            ("pet-", "dances", None),
            ("main", "len-overlay-", None),
            ("pet-b", "len-overlay", None),
            ("main", "settings-a", None),
            ("pet-b", "settings-b", Some("settings.html")),
            ("pet-b", "message-b", Some("message.html")),
            ("pet-b", "ask-b", Some("ask.html")),
            ("pet-b", "ask-a", None),
            ("pet-b", "pet-a", None),
            ("pet-b", "settings", None),
            ("pet-b", "threads", None),
            ("pet-b", "main", None),
            ("pet-", "ask-", None),
            ("ask-b", "pet-a", None),
            ("settings", "pet-a", None),
        ] {
            assert_eq!(page_for(caller, label), page, "{caller} -> {label}");
        }
    }

    #[test]
    fn overlay_pages_are_created_without_activation() {
        for (page, no_activate) in [
            ("len-overlay.html", true),
            ("message.html", true),
            ("threads.html", true),
            ("character-menu.html", true),
            ("settings.html", false),
            ("index.html", false),
            ("ask.html", false),
            ("len-overlay.html?x=1", false),
        ] {
            assert_eq!(no_activate_page(page), no_activate, "{page}");
        }
    }

    #[test]
    fn the_no_activate_bit_is_additive() {
        // WS_EX_NOACTIVATE is 0x08000000; existing bits survive untouched.
        assert_eq!(with_no_activate(0), 0x0800_0000);
        assert_eq!(with_no_activate(0x0000_0008), 0x0800_0008);
        assert_eq!(with_no_activate(with_no_activate(0x0000_0001)), 0x0800_0001);
    }

    #[test]
    fn a_window_loads_its_own_page_only() {
        for (url, loads) in [
            (WebviewUrl::App("ask.html".into()), true),
            (WebviewUrl::App("ask.html?preset=b".into()), true),
            (WebviewUrl::App("index.html?preset=b".into()), false),
            (WebviewUrl::App("//evil.com/ask.html".into()), false),
            (WebviewUrl::App("/ask.html".into()), false),
            (WebviewUrl::App("../ask.html".into()), false),
            (WebviewUrl::App("ask.html#x?y".into()), false),
            (
                WebviewUrl::External("https://example.com/ask.html".parse().unwrap()),
                false,
            ),
        ] {
            assert_eq!(loads_page(&url, "ask.html"), loads, "{url:?}");
        }
    }
}
