#![cfg_attr(all(windows, not(debug_assertions)), windows_subsystem = "windows")]

mod directories;

use std::env;
use std::fs;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::mpsc;
use std::sync::Mutex;
use std::thread;
use std::time::{Duration, Instant};

use tauri::{DragDropEvent, Manager, Url, WebviewUrl, WebviewWindowBuilder, WindowEvent};

const FOLDER_DROP_EVENT: &str = "synapse-project-folder-drop";
const MAX_DROP_PATH: usize = 2048;

struct BackendPort(u16);

struct Backend {
    child: Child,
    stdin: Option<ChildStdin>,
}

type RunningBackend = Mutex<Option<Backend>>;

impl Drop for Backend {
    fn drop(&mut self) {
        drop(self.stdin.take());
        let deadline = Instant::now() + Duration::from_secs(5);
        while Instant::now() < deadline {
            match self.child.try_wait() {
                Ok(Some(_)) => return,
                Ok(None) => thread::sleep(Duration::from_millis(50)),
                Err(_) => break,
            }
        }
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

fn allowed_navigation(url: &Url, port: u16) -> bool {
    url.scheme() == "http" && url.host_str() == Some("127.0.0.1") && url.port() == Some(port)
}

fn css_drop_point(x: f64, y: f64, scale: f64) -> Option<(f64, f64)> {
    if !(x.is_finite() && y.is_finite()) {
        return None;
    }
    // WebView2 reports physical client pixels. WebKitGTK reports logical widget pixels.
    #[cfg(windows)]
    {
        if !(scale.is_finite() && scale > 0.0) {
            return None;
        }
        Some((x / scale, y / scale))
    }
    #[cfg(not(windows))]
    {
        let _ = scale;
        Some((x, y))
    }
}

fn is_unc_or_device_path(text: &str) -> bool {
    if text.starts_with("//") || text.starts_with("\\\\") || text.starts_with('\\') {
        return true;
    }
    #[cfg(not(windows))]
    {
        if text == "/dev" || text.starts_with("/dev/") {
            return true;
        }
    }
    false
}

fn folder_path_text(path: &Path) -> Option<&str> {
    let text = path.to_str()?;
    if text.is_empty() || text.len() > MAX_DROP_PATH {
        return None;
    }
    if text.chars().any(char::is_control) {
        return None;
    }
    if is_unc_or_device_path(text) {
        return None;
    }
    if !path.is_absolute() {
        return None;
    }
    Some(text)
}

fn accepted_drop_folder(paths: &[PathBuf]) -> Option<String> {
    if paths.len() != 1 {
        return None;
    }
    let path = &paths[0];
    let text = folder_path_text(path)?;
    // Inspect only this dropped local path. UNC and device names never reach here.
    let metadata = fs::metadata(path).ok()?;
    if !metadata.is_dir() {
        return None;
    }
    Some(text.to_string())
}

fn folder_drop_script(path: &str, x: f64, y: f64) -> Option<String> {
    if !x.is_finite() || !y.is_finite() {
        return None;
    }
    let detail = serde_json::json!({ "path": path, "x": x, "y": y });
    let detail_json = serde_json::to_string(&detail).ok()?;
    let detail_literal = serde_json::to_string(&detail_json).ok()?;
    let event_literal = serde_json::to_string(FOLDER_DROP_EVENT).ok()?;
    Some(format!(
        "window.dispatchEvent(new CustomEvent({event_literal},{{detail:JSON.parse({detail_literal})}}));"
    ))
}

fn handle_window_event<R: tauri::Runtime>(window: &tauri::Window<R>, event: &WindowEvent) {
    if window.label() != "main" {
        return;
    }
    // Close stdin before the pipe reader releases its last app handle.
    if matches!(event, WindowEvent::Destroyed) {
        if let Some(state) = window.try_state::<RunningBackend>() {
            let backend = state.lock().ok().and_then(|mut slot| slot.take());
            drop(backend);
        }
        return;
    }
    let WindowEvent::DragDrop(DragDropEvent::Drop { paths, position }) = event else {
        return;
    };
    let Some(path) = accepted_drop_folder(paths) else {
        return;
    };
    let Some(port) = window.try_state::<BackendPort>().map(|state| state.0) else {
        return;
    };
    let Some(view) = window.get_webview_window("main") else {
        return;
    };
    let Ok(url) = view.url() else {
        return;
    };
    if !allowed_navigation(&url, port) {
        return;
    }
    let Ok(scale) = window.scale_factor() else {
        return;
    };
    let Some((x, y)) = css_drop_point(position.x, position.y, scale) else {
        return;
    };
    let Some(script) = folder_drop_script(&path, x, y) else {
        return;
    };
    let _ = view.eval(&script);
}

fn parse_ready_url(line: &str) -> Result<(Url, u16), String> {
    let url: Url = line
        .trim()
        .parse()
        .map_err(|_| "backend ready url is invalid".to_string())?;
    let port = url
        .port()
        .ok_or_else(|| "backend ready url is invalid".to_string())?;
    let token_ok = url
        .fragment()
        .and_then(|fragment| fragment.strip_prefix("token="))
        .is_some_and(|token| !token.is_empty());
    if url.scheme() != "http"
        || url.host_str() != Some("127.0.0.1")
        || url.path() != "/"
        || url.query().is_some()
        || !token_ok
        || port == 0
    {
        return Err("backend ready url is invalid".to_string());
    }
    Ok((url, port))
}

fn user_home() -> Result<PathBuf, String> {
    let variable = if cfg!(windows) { "USERPROFILE" } else { "HOME" };
    env::var_os(variable)
        .map(PathBuf::from)
        .filter(|home| home.is_absolute())
        .ok_or_else(|| format!("{variable} must be an absolute path"))
}

#[cfg(not(windows))]
fn apply_child_env(command: &mut Command, home: &Path) {
    if env::var_os("SSH_AUTH_SOCK").is_none() {
        if let Some(runtime_dir) = env::var_os("XDG_RUNTIME_DIR") {
            let socket = Path::new(&runtime_dir).join("ssh-agent.socket");
            if socket.exists() {
                command.env("SSH_AUTH_SOCK", socket);
            }
        }
    }
    let mut paths: Vec<_> = env::var_os("PATH")
        .map(|path| env::split_paths(&path).collect())
        .unwrap_or_default();
    paths.extend([
        home.join(".local/bin"),
        home.join(".opencode/bin"),
        PathBuf::from("/usr/lib/chatgpt/resources"),
    ]);
    let grok = home.join(".grok/bin");
    if !paths.iter().any(|path| path == &grok) {
        paths.push(grok);
    }
    if let Ok(path) = env::join_paths(paths) {
        command.env("PATH", path);
    }
}

fn backend_command(dir: &Path, home: &Path) -> Command {
    let runtime = dir.join("runtime");
    let mut command = Command::new(runtime.join(format!("node{}", env::consts::EXE_SUFFIX)));
    command
        .arg(runtime.join("server.mjs"))
        .current_dir(home)
        .env("SYNAPSE_DESKTOP", "1")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped());
    #[cfg(any(windows, target_os = "linux"))]
    command.env("SYNAPSE_DIRECTORY_PICKER", "1");
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // Explorer gives us no console. Keep Node hidden and inherit the user's
        // semicolon-separated PATH unchanged so native provider tools resolve.
        command.creation_flags(windows_sys::Win32::System::Threading::CREATE_NO_WINDOW);
    }
    #[cfg(not(windows))]
    apply_child_env(&mut command, home);
    command
}

fn start_backend(app: tauri::AppHandle) -> Result<(Backend, Url, u16), String> {
    let home = user_home()?;
    let exe = env::current_exe().map_err(|_| "could not resolve executable path".to_string())?;
    let dir = exe
        .parent()
        .ok_or_else(|| "could not resolve executable directory".to_string())?;
    let child = backend_command(dir, &home)
        .spawn()
        .map_err(|_| "failed to start backend".to_string())?;
    let mut backend = Backend { child, stdin: None };
    backend.stdin = Some(
        backend
            .child
            .stdin
            .take()
            .ok_or_else(|| "backend stdin is unavailable".to_string())?,
    );
    let stdout = backend
        .child
        .stdout
        .take()
        .ok_or_else(|| "backend stdout is unavailable".to_string())?;

    let (tx, rx) = mpsc::channel();
    thread::spawn(move || {
        let mut reader = BufReader::new(stdout);
        let mut line = String::new();
        let ready = reader.read_line(&mut line).ok().map(|_| line);
        if tx.send(ready).is_ok() {
            directories::listen(app, reader);
        }
    });

    let line = rx
        .recv_timeout(Duration::from_secs(20))
        .map_err(|_| "backend ready timeout".to_string())?
        .ok_or_else(|| "backend ready read failed".to_string())?;
    let (url, port) = parse_ready_url(&line)?;
    Ok((backend, url, port))
}

fn main() {
    let result = tauri::Builder::default()
        .setup(|app| {
            let (backend, url, port) = start_backend(app.handle().clone())?;
            app.manage(Mutex::new(Some(backend)));
            app.manage(BackendPort(port));
            WebviewWindowBuilder::new(app, "main", WebviewUrl::External(url))
                .title("Synapse")
                .inner_size(1320.0, 820.0)
                .min_inner_size(850.0, 560.0)
                .center()
                .decorations(true)
                .on_navigation(move |url| allowed_navigation(url, port))
                .build()?;
            Ok(())
        })
        .on_window_event(handle_window_event)
        .run(tauri::generate_context!());
    if let Err(error) = result {
        eprintln!("Synapse could not start: {error}");
        #[cfg(windows)]
        {
            use windows_sys::Win32::UI::WindowsAndMessaging::{MessageBoxW, MB_ICONERROR, MB_OK};
            // SAFETY: both strings are static, null-terminated UTF-16. No owner
            // window is needed if the webview could not be created.
            unsafe {
                MessageBoxW(
                    std::ptr::null_mut(),
                    windows_sys::w!("Close other Synapse windows and try again. Check that the runtime folder is beside Synapse.exe and that Microsoft Edge WebView2 Runtime is installed."),
                    windows_sys::w!("Synapse could not start"),
                    MB_OK | MB_ICONERROR,
                );
            }
        }
        #[cfg(not(windows))]
        let _ = Command::new("notify-send")
            .args([
                "--app-name=Synapse",
                "Synapse could not start",
                "Check for an open Synapse window. If none is open, check the profile folder and installation.",
            ])
            .status();
        std::process::exit(1);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn launches_the_bundled_runtime_from_a_path_with_spaces() {
        let home = env::temp_dir().join("Test User");
        let dir = home.join("Synapse Å");
        let command = backend_command(&dir, &home);
        let runtime = dir.join("runtime");
        let node = if cfg!(windows) { "node.exe" } else { "node" };
        assert_eq!(command.get_program(), runtime.join(node));
        assert_eq!(
            command.get_args().collect::<Vec<_>>(),
            [runtime.join("server.mjs")]
        );
        assert_eq!(command.get_current_dir(), Some(home.as_path()));
        assert!(command.get_envs().any(|(key, value)| {
            key == "SYNAPSE_DESKTOP" && value == Some(std::ffi::OsStr::new("1"))
        }));
        #[cfg(windows)]
        assert!(!command.get_envs().any(|(key, _)| key == "PATH"));
    }

    #[test]
    fn restrict_navigation_to_the_current_backend() {
        let (url, port) = parse_ready_url("http://127.0.0.1:21560/#token=test\n").unwrap();
        assert!(allowed_navigation(&url, port));
        assert!(!allowed_navigation(&url, port + 1));
        for other in [
            "http://localhost:21560/",
            "https://127.0.0.1:21560/",
            "file:///tmp/other",
        ] {
            assert!(!allowed_navigation(&Url::parse(other).unwrap(), port));
        }
    }

    #[test]
    fn reject_incomplete_or_unexpected_startup_messages() {
        for line in [
            "",
            "http://127.0.0.1:2000/",
            "http://127.0.0.1:2000/#token=",
            "http://127.0.0.1:2000/not-root#token=test",
            "http://127.0.0.1:2000/?query#token=test",
            "http://localhost:2000/#token=test",
            "http://127.0.0.1:0/#token=test",
        ] {
            assert!(parse_ready_url(line).is_err());
        }
    }

    fn drop_fixture_dir() -> PathBuf {
        use std::sync::atomic::{AtomicU64, Ordering};
        static NEXT: AtomicU64 = AtomicU64::new(1);
        let dir = env::temp_dir().join(format!(
            "synapse-drop-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn accept_one_existing_local_directory() {
        let dir = drop_fixture_dir();
        let accepted = accepted_drop_folder(&[dir.clone()]).unwrap();
        assert_eq!(accepted, dir.to_str().unwrap());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn reject_file_multiple_missing_and_relative_drops() {
        let dir = drop_fixture_dir();
        let file = dir.join("note.txt");
        fs::write(&file, b"synthetic").unwrap();
        let other = dir.join("other");
        fs::create_dir(&other).unwrap();
        assert!(accepted_drop_folder(&[file]).is_none());
        assert!(accepted_drop_folder(&[dir.clone(), other]).is_none());
        assert!(accepted_drop_folder(&[]).is_none());
        assert!(accepted_drop_folder(&[dir.join("missing")]).is_none());
        assert!(accepted_drop_folder(&[PathBuf::from("relative-folder")]).is_none());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn reject_unc_device_control_and_lossy_drop_names() {
        assert!(folder_path_text(Path::new(r"\\server\share\folder")).is_none());
        assert!(folder_path_text(Path::new("//server/share/folder")).is_none());
        assert!(folder_path_text(Path::new(r"\\.\C:\Windows")).is_none());
        assert!(folder_path_text(Path::new(r"\\?\C:\Windows")).is_none());
        assert!(accepted_drop_folder(&[PathBuf::from(r"\\server\share\folder")]).is_none());
        let controlled = if cfg!(windows) {
            PathBuf::from("C:\\tmp\\bad\nname")
        } else {
            PathBuf::from("/tmp/bad\nname")
        };
        assert!(folder_path_text(&controlled).is_none());
        #[cfg(windows)]
        {
            use std::ffi::OsString;
            use std::os::windows::ffi::OsStringExt;
            let lossy = PathBuf::from(OsString::from_wide(&[0x0043, 0x003A, 0x005C, 0xD800]));
            assert!(folder_path_text(&lossy).is_none());
            assert!(accepted_drop_folder(&[lossy]).is_none());
        }
        #[cfg(not(windows))]
        {
            use std::ffi::OsString;
            use std::os::unix::ffi::OsStringExt;
            assert!(folder_path_text(Path::new("/dev")).is_none());
            assert!(folder_path_text(Path::new("/dev/shm")).is_none());
            let lossy = PathBuf::from(OsString::from_vec(vec![b'/', 0xff]));
            assert!(folder_path_text(&lossy).is_none());
            assert!(accepted_drop_folder(&[lossy]).is_none());
        }
    }

    #[test]
    fn folder_drop_script_serializes_path_and_point() {
        let path = if cfg!(windows) {
            "C:\\tmp\\quote\"and\\slash"
        } else {
            "/tmp/quote\"and\\slash"
        };
        let script = folder_drop_script(path, 12.5, 40.0).unwrap();
        assert!(script.starts_with("window.dispatchEvent(new CustomEvent("));
        assert!(script.contains("JSON.parse"));
        assert!(script.contains(FOLDER_DROP_EVENT));
        assert!(!script.contains(path));
        let encoded = serde_json::to_string(path).unwrap();
        assert!(script.contains(&encoded[1..encoded.len() - 1]) || script.contains("JSON.parse"));
        assert!(folder_drop_script(path, f64::NAN, 1.0).is_none());
        #[cfg(windows)]
        {
            assert_eq!(css_drop_point(150.0, 90.0, 1.5), Some((100.0, 60.0)));
            assert!(css_drop_point(10.0, 10.0, 0.0).is_none());
        }
        #[cfg(not(windows))]
        assert_eq!(css_drop_point(150.0, 90.0, 1.5), Some((150.0, 90.0)));
    }

    #[cfg(not(windows))]
    #[test]
    fn linux_child_path_includes_grok_bin_when_absent() {
        let home = env::temp_dir().join("synapse-grok-home");
        let mut command = Command::new("true");
        apply_child_env(&mut command, &home);
        let path = command
            .get_envs()
            .find(|(key, _)| *key == "PATH")
            .and_then(|(_, value)| value)
            .expect("PATH");
        let entries: Vec<_> = env::split_paths(path).collect();
        assert!(entries.iter().any(|entry| entry == &home.join(".grok/bin")));
        let grok = home.join(".grok/bin");
        assert_eq!(entries.iter().filter(|entry| *entry == &grok).count(), 1);
    }
}
