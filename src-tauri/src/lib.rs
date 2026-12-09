mod notes;
mod recovery;

use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::TrayIconBuilder;
use tauri::{AppHandle, Emitter, Manager, State, WebviewWindow};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

/// What decides Float's window level on macOS. The window sits at the overlay
/// level while it is pinned or focused, so a summon always lands over
/// full-screen apps and unpinning only lets it fall behind on blur. While the
/// folder chooser is open it drops to the normal level, because the chooser
/// belongs to another process and would otherwise open underneath it.
#[derive(Default)]
struct Overlay {
    pinned: AtomicBool,
    choosing_folder: AtomicBool,
}

impl Overlay {
    /// False when a chooser is already open: a second one would end up underneath Float as soon
    /// as the first closed and cleared the flag.
    fn begin_choosing(&self) -> bool {
        !self.choosing_folder.swap(true, Ordering::Relaxed)
    }

    fn on_top(&self, focused: bool) -> bool {
        !self.choosing_folder.load(Ordering::Relaxed) && (self.pinned.load(Ordering::Relaxed) || focused)
    }
}

/// Raises the window above full-screen apps. Tauri's always-on-top uses the
/// floating level and sets it asynchronously, which can race with this; the
/// status level plus FullScreenAuxiliary is what lets the window sit over a
/// full-screen Space. It only works because the app runs with the Accessory
/// activation policy (see `run`), otherwise macOS switches Spaces instead.
#[cfg(target_os = "macos")]
fn apply_overlay_level(window: &WebviewWindow, on_top: bool) {
    use objc2_app_kit::{NSNormalWindowLevel, NSStatusWindowLevel, NSWindow, NSWindowCollectionBehavior};

    let handle = window.clone();
    let _ = window.run_on_main_thread(move || {
        let Ok(ptr) = handle.ns_window() else { return };
        let ns_window: &NSWindow = unsafe { &*(ptr as *const NSWindow) };
        let behavior = NSWindowCollectionBehavior::CanJoinAllSpaces
            | NSWindowCollectionBehavior::FullScreenAuxiliary
            | NSWindowCollectionBehavior::Stationary;
        ns_window.setCollectionBehavior(behavior);
        ns_window.setLevel(if on_top { NSStatusWindowLevel } else { NSNormalWindowLevel });
    });
}

#[tauri::command]
fn set_always_on_top(window: WebviewWindow, overlay: State<Overlay>, always_on_top: bool) -> Result<(), String> {
    overlay.pinned.store(always_on_top, Ordering::Relaxed);
    #[cfg(target_os = "macos")]
    apply_overlay_level(&window, overlay.on_top(window.is_focused().unwrap_or(false)));
    #[cfg(not(target_os = "macos"))]
    window.set_always_on_top(always_on_top).map_err(|e| e.to_string())?;
    Ok(())
}

fn show_window(window: &WebviewWindow) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let _ = window.app_handle().show();
        apply_overlay_level(window, window.state::<Overlay>().on_top(true));
    }
    let _ = window.unminimize();
    window.show().map_err(|e| e.to_string())?;
    window.set_focus().map_err(|e| e.to_string())
}

/// Hiding the app as well as the window is what makes macOS hand focus back
/// to the app the user was in before summoning Float.
fn dismiss_window(window: &WebviewWindow) -> Result<(), String> {
    window.hide().map_err(|e| e.to_string())?;
    #[cfg(target_os = "macos")]
    if window.label() == "main" {
        let _ = window.app_handle().hide();
    }
    Ok(())
}

/// A visible window the user has clicked away from, or one sitting behind
/// another app, is brought forward rather than hidden.
fn toggle_window(window: &WebviewWindow) -> Result<(), String> {
    if window.is_visible().map_err(|e| e.to_string())? && window.is_focused().unwrap_or(false) {
        dismiss_window(window)
    } else {
        show_window(window)
    }
}

#[tauri::command]
fn hide_window(window: WebviewWindow) -> Result<(), String> {
    dismiss_window(&window)
}

#[tauri::command]
fn minimize_window(window: WebviewWindow) -> Result<(), String> {
    // As an accessory app Float has no Dock to minimise into, so hide instead.
    dismiss_window(&window)
}

#[tauri::command]
fn open_url(url: String) -> Result<(), String> {
    if !url.starts_with("https://") {
        return Err(format!("Only https links can be opened: {url}"));
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(&url)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("cmd")
            .args(["/c", "start", &url])
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(target_os = "linux")]
    {
        std::process::Command::new("xdg-open")
            .arg(&url)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// How long quitting waits for the webview to write unsaved text. A folder that
/// cannot be reached fails fast, so this only bounds a webview that never answers.
const QUIT_FLUSH_TIMEOUT: Duration = Duration::from_millis(1500);

/// Text typed in the last moments before a quit is still waiting in the webview
/// for its write. Every exit is held back once so the webview can write it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
enum Quit {
    #[default]
    NotAsked,
    Flushing,
    Flushed,
}

#[derive(Debug, PartialEq, Eq)]
enum OnExitRequest {
    /// Hold the exit and ask the webview to save.
    AskToFlush,
    /// Hold the exit: the webview has been asked and has not answered yet.
    Wait,
    Exit,
}

#[derive(Default)]
struct QuitGate(Mutex<Quit>);

impl QuitGate {
    fn exit_requested(&self) -> OnExitRequest {
        let mut quit = self.0.lock().unwrap();
        match *quit {
            Quit::NotAsked => {
                *quit = Quit::Flushing;
                OnExitRequest::AskToFlush
            }
            Quit::Flushing => OnExitRequest::Wait,
            Quit::Flushed => OnExitRequest::Exit,
        }
    }

    fn flushed(&self) {
        *self.0.lock().unwrap() = Quit::Flushed;
    }
}

fn exit_after_flush(app: &AppHandle) {
    app.state::<QuitGate>().flushed();
    app.exit(0);
}

/// The webview calls this once the notes are written, in answer to `quit-requested`.
#[tauri::command]
fn finish_quit(app: AppHandle) {
    exit_after_flush(&app);
}

/// Tauri's default menu with its Quit item replaced. The stock item sends
/// `terminate:`, which ends the process without a chance to save; this one goes
/// through `AppHandle::exit`, which the run loop holds until the notes are written.
#[cfg(target_os = "macos")]
fn app_menu(app: &AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    use tauri::menu::MenuItemKind;

    let menu = Menu::default(app)?;
    if let Some(MenuItemKind::Submenu(app_items)) = menu.items()?.first()
        && let Some(stock_quit @ MenuItemKind::Predefined(_)) = app_items.items()?.last()
    {
        app_items.remove(stock_quit)?;
        app_items.append(&MenuItem::with_id(app, "quit", "Quit Float", true, Some("CmdOrCtrl+Q"))?)?;
    }
    Ok(menu)
}

fn uses_default_dir(stored: Option<&str>, default: &std::path::Path) -> bool {
    stored.is_none_or(|dir| std::path::Path::new(dir) == default)
}

#[derive(Debug, serde::Serialize)]
struct DefaultDir {
    path: String,
    /// Why the folder could not be created. The path is still the one to use, so a later try can succeed.
    error: Option<String>,
}

/// `stored` is the folder Float is set to use, or None on a first run. The default
/// folder is created only when it is the one in use, so someone who keeps notes
/// elsewhere does not get an empty ~/Documents/Float back on every launch.
fn default_dir(home: &std::path::Path, stored: Option<&str>) -> DefaultDir {
    let path = home.join("Documents").join("Float");
    let error = uses_default_dir(stored, &path)
        .then(|| std::fs::create_dir_all(&path).err())
        .flatten()
        .map(|e| format!("Could not create {}: {e}", path.display()));
    DefaultDir { path: path.to_string_lossy().to_string(), error }
}

#[tauri::command]
fn get_default_notes_dir(stored: Option<String>) -> DefaultDir {
    let home = std::env::var("HOME").unwrap_or_else(|_| ".".to_string());
    default_dir(std::path::Path::new(&home), stored.as_deref())
}

#[tauri::command]
fn reveal_in_finder(path: String) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let _ = std::process::Command::new("open")
            .arg(&path)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(target_os = "windows")]
    {
        let _ = std::process::Command::new("explorer")
            .arg(&path)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(target_os = "linux")]
    {
        let _ = std::process::Command::new("xdg-open")
            .arg(&path)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Async so the chooser does not block the main thread. `tell me to activate`
/// brings osascript, and so its chooser, in front of Float.
#[tauri::command]
async fn pick_folder(window: WebviewWindow) -> Result<Option<String>, String> {
    #[cfg(target_os = "macos")]
    {
        let overlay = window.state::<Overlay>();
        if !overlay.begin_choosing() {
            return Ok(None);
        }
        apply_overlay_level(&window, false);
        let output = tauri::async_runtime::spawn_blocking(|| {
            std::process::Command::new("osascript")
                .args([
                    "-e",
                    "tell me to activate",
                    "-e",
                    r#"POSIX path of (choose folder with prompt "Select folder to store Float notes:")"#,
                ])
                .output()
        })
        .await;
        overlay.choosing_folder.store(false, Ordering::Relaxed);
        let _ = show_window(&window);
        let output = output.map_err(|e| e.to_string())?.map_err(|e| e.to_string())?;
        chosen_folder(output.status.success(), &output.stdout, &output.stderr)
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = window;
        Ok(None)
    }
}

/// Reads osascript's answer to `choose folder`. Cancelling is AppleScript
/// error -128 and is not a failure.
fn chosen_folder(succeeded: bool, stdout: &[u8], stderr: &[u8]) -> Result<Option<String>, String> {
    if !succeeded {
        let stderr = String::from_utf8_lossy(stderr);
        return if stderr.contains("(-128)") { Ok(None) } else { Err(stderr.trim().to_string()) };
    }
    let stdout = String::from_utf8_lossy(stdout);
    let path = stdout.strip_suffix('\n').unwrap_or(&stdout);
    Ok((!path.is_empty()).then(|| path.to_string()))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default();
    #[cfg(target_os = "macos")]
    let builder = builder.menu(app_menu);
    builder
        .manage(Overlay { pinned: AtomicBool::new(true), ..Default::default() })
        .manage(QuitGate::default())
        // The tray menu and the app menu both land here.
        .on_menu_event(|app, event| match event.id.as_ref() {
            "show" => {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = show_window(&window);
                }
            }
            "quit" => app.exit(0),
            _ => {}
        })
        .on_window_event(|window, event| {
            #[cfg(target_os = "macos")]
            if window.label() == "main"
                && let tauri::WindowEvent::Focused(focused) = event
                && let Some(webview) = window.app_handle().get_webview_window(window.label())
            {
                apply_overlay_level(&webview, window.state::<Overlay>().on_top(*focused));
            }
            #[cfg(not(target_os = "macos"))]
            let _ = (window, event);
        })
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app: &AppHandle, _shortcut: &Shortcut, event| {
                    if event.state() == ShortcutState::Pressed
                        && let Some(window) = app.get_webview_window("main")
                    {
                        let _ = toggle_window(&window);
                    }
                })
                .build(),
        )
        .setup(|app| {
            if cfg!(debug_assertions) {
                app.handle().plugin(
                    tauri_plugin_log::Builder::default()
                        .level(log::LevelFilter::Info)
                        .build(),
                )?;
            }

            // Register global shortcut (Option+Space or Alt+Space)
            if let Ok(shortcut) = "Alt+Space".parse::<Shortcut>()
                && let Err(err) = app.global_shortcut().register(shortcut)
            {
                eprintln!("Failed to register global shortcut Alt+Space: {}", err);
            }

            // Accessory apps (like Spotlight and Raycast) can draw over another
            // app's full-screen Space. macOS decides this when a window is
            // created, so the policy must be set first: the main window has
            // `create: false` in tauri.conf.json and is built here instead.
            #[cfg(target_os = "macos")]
            app.set_activation_policy(tauri::ActivationPolicy::Accessory);

            let window_config = app
                .config()
                .app
                .windows
                .iter()
                .find(|w| w.label == "main")
                .ok_or("tauri.conf.json has no main window")?
                .clone();
            let window = tauri::WebviewWindowBuilder::from_config(app.handle(), &window_config)?.build()?;
            #[cfg(target_os = "macos")]
            apply_overlay_level(&window, true);

            let show = MenuItem::with_id(app, "show", "Show Float (⌥Space)", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "Quit Float", true, Some("CmdOrCtrl+Q"))?;
            let menu = Menu::with_items(app, &[&show, &PredefinedMenuItem::separator(app)?, &quit])?;
            let tray = TrayIconBuilder::with_id("float-tray").tooltip("Float").menu(&menu);
            // Template image: macOS tints it to match light and dark menu bars.
            let tray_icon = tauri::image::Image::from_bytes(include_bytes!("../icons/tray-template.png"))?;
            tray.icon_templated(tray_icon).build(app)?;

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            set_always_on_top,
            hide_window,
            minimize_window,
            open_url,
            get_default_notes_dir,
            reveal_in_finder,
            pick_folder,
            finish_quit,
            notes::scan_notes,
            notes::write_note,
            notes::rename_note,
            notes::trash_note,
            recovery::save_recovery,
            recovery::load_recovery
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app, event| match event {
            // Float has no Dock icon, so opening it again from Finder, Spotlight
            // or Launchpad is how people look for a window that will not appear.
            #[cfg(target_os = "macos")]
            tauri::RunEvent::Reopen { .. } => {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = show_window(&window);
                }
            }
            // A restart for an update cannot be held back, and the webview saves before asking for one.
            tauri::RunEvent::ExitRequested { code, api, .. } if code != Some(tauri::RESTART_EXIT_CODE) => {
                match app.state::<QuitGate>().exit_requested() {
                    OnExitRequest::Exit => {}
                    OnExitRequest::Wait => api.prevent_exit(),
                    OnExitRequest::AskToFlush => {
                        api.prevent_exit();
                        if app.emit("quit-requested", ()).is_err() {
                            exit_after_flush(app);
                            return;
                        }
                        let app = app.clone();
                        std::thread::spawn(move || {
                            std::thread::sleep(QUIT_FLUSH_TIMEOUT);
                            exit_after_flush(&app);
                        });
                    }
                }
            }
            _ => {}
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn overlay(pinned: bool, choosing_folder: bool) -> Overlay {
        Overlay { pinned: AtomicBool::new(pinned), choosing_folder: AtomicBool::new(choosing_folder) }
    }

    #[test]
    fn stays_on_top_while_pinned_or_focused() {
        assert!(overlay(true, false).on_top(false));
        assert!(overlay(false, false).on_top(true));
        assert!(!overlay(false, false).on_top(false));
    }

    #[test]
    fn drops_below_the_folder_chooser_even_when_pinned_and_focused() {
        assert!(!overlay(true, true).on_top(true));
    }

    #[test]
    fn chosen_folder_keeps_the_path_exactly() {
        assert_eq!(
            chosen_folder(true, b" My Notes/Vault /\n", b""),
            Ok(Some(" My Notes/Vault /".to_string()))
        );
    }

    #[test]
    fn cancelling_the_chooser_is_not_an_error() {
        assert_eq!(chosen_folder(false, b"", b"0:61: execution error: User canceled. (-128)\n"), Ok(None));
    }

    #[test]
    fn other_chooser_failures_return_the_error() {
        assert_eq!(
            chosen_folder(false, b"", b"0:61: execution error: Not authorised. (-1743)\n"),
            Err("0:61: execution error: Not authorised. (-1743)".to_string())
        );
    }

    #[test]
    fn an_exit_is_held_once_until_the_notes_are_flushed() {
        let gate = QuitGate::default();
        assert_eq!(gate.exit_requested(), OnExitRequest::AskToFlush);
        assert_eq!(gate.exit_requested(), OnExitRequest::Wait, "a second Quit must not skip the flush");
        gate.flushed();
        assert_eq!(gate.exit_requested(), OnExitRequest::Exit);
    }

    #[test]
    fn the_default_folder_is_only_created_when_it_is_the_one_in_use() {
        let default = std::path::Path::new("/Users/x/Documents/Float");
        assert!(uses_default_dir(None, default));
        assert!(uses_default_dir(Some("/Users/x/Documents/Float"), default));
        assert!(!uses_default_dir(Some("/Users/x/Notes"), default));
    }

    #[test]
    fn a_default_folder_that_cannot_be_created_is_still_named_in_full() {
        let blocked = std::env::temp_dir().join(format!("float-home-test-{}", std::process::id()));
        std::fs::write(&blocked, "a file where the home folder should be").unwrap();
        let found = default_dir(&blocked, None);
        let _ = std::fs::remove_file(&blocked);

        let path = blocked.join("Documents").join("Float");
        assert_eq!(found.path, path.to_string_lossy());
        assert!(found.error.unwrap().starts_with(&format!("Could not create {}: ", path.display())));
        assert!(default_dir(&blocked, Some("/Users/x/Notes")).error.is_none(), "a folder in use elsewhere is not created");
    }

    #[test]
    fn a_second_folder_chooser_is_not_opened_while_one_is_showing() {
        let overlay = overlay(true, false);
        assert!(overlay.begin_choosing());
        assert!(!overlay.begin_choosing());
        assert!(!overlay.on_top(true));
    }

    #[test]
    fn empty_output_is_no_folder() {
        assert_eq!(chosen_folder(true, b"\n", b""), Ok(None));
    }
}
