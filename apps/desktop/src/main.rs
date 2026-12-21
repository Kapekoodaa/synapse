use std::env;
use std::io::{BufRead, BufReader};
use std::path::Path;
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::mpsc;
use std::sync::Mutex;
use std::thread;
use std::time::{Duration, Instant};

use tauri::{Manager, Url, WebviewUrl, WebviewWindowBuilder};

struct Backend {
    child: Child,
    stdin: Option<ChildStdin>,
}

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

fn apply_child_env(command: &mut Command, home: &str) {
    if env::var_os("SSH_AUTH_SOCK").is_none() {
        if let Some(runtime_dir) = env::var_os("XDG_RUNTIME_DIR") {
            let socket = Path::new(&runtime_dir).join("ssh-agent.socket");
            if socket.exists() {
                command.env("SSH_AUTH_SOCK", socket);
            }
        }
    }
    let current = env::var("PATH").unwrap_or_default();
    let suffix = format!("{home}/.local/bin:{home}/.opencode/bin:/usr/lib/chatgpt/resources");
    let path = if current.is_empty() {
        suffix
    } else {
        format!("{current}:{suffix}")
    };
    command.env("PATH", path);
}

fn start_backend() -> Result<(Backend, Url, u16), String> {
    let home = env::var("HOME").map_err(|_| "HOME is not set".to_string())?;
    let exe = env::current_exe().map_err(|_| "could not resolve executable path".to_string())?;
    let dir = exe
        .parent()
        .ok_or_else(|| "could not resolve executable directory".to_string())?;
    let mut command = Command::new(dir.join("runtime").join("node"));
    command
        .arg(dir.join("runtime").join("server.mjs"))
        .current_dir(&home)
        .env("SYNAPSE_DESKTOP", "1")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped());
    apply_child_env(&mut command, &home);

    let child = command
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
        let _ = tx.send(ready);
        let mut discard = String::new();
        while reader.read_line(&mut discard).ok().is_some_and(|n| n > 0) {
            discard.clear();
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
            let (backend, url, port) = start_backend()?;
            app.manage(Mutex::new(backend));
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
        .run(tauri::generate_context!());
    if let Err(error) = result {
        eprintln!("Synapse could not start: {error}");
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
}
