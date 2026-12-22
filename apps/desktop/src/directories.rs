//! Folder chooser for the packaged app. The loopback webview is not granted
//! Tauri IPC or filesystem access. Only the authenticated backend can request a
//! picker over its existing private pipes, with no caller-supplied path or title.
use super::{accepted_drop_folder, allowed_navigation, BackendPort, RunningBackend};
use serde_json::{json, Value};
use std::io::{BufRead, Read, Write};
use std::path::PathBuf;
use std::sync::mpsc;
use tauri::{AppHandle, Manager, WebviewWindow};

const MAX_REQUEST: u64 = 256;
type Choice = Result<Option<PathBuf>, ()>;

fn request(line: &[u8]) -> Option<(String, &'static str)> {
    let value: Value = serde_json::from_slice(line).ok()?;
    if value.as_object()?.len() != 3 || value.get("type")? != "pickDirectory" {
        return None;
    }
    let id = value.get("id")?.as_str()?;
    if id.len() != 32
        || !id
            .bytes()
            .all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
    {
        return None;
    }
    let title = match value.get("target")?.as_str()? {
        "root" => "Choose project folder",
        "vault" => "Choose Markdown vault",
        _ => return None,
    };
    Some((id.to_owned(), title))
}

fn reply(id: &str, choice: Choice) -> Value {
    let mut result = json!({"type":"directoryPicked", "id":id});
    match choice {
        Ok(None) => result["path"] = Value::Null,
        Ok(Some(path)) => match accepted_drop_folder(&[path]) {
            Some(value) => result["path"] = Value::String(value),
            None => result["error"] = Value::Bool(true),
        },
        Err(()) => result["error"] = Value::Bool(true),
    }
    result
}

#[cfg(windows)]
fn show(window: &WebviewWindow, title: &str) -> Choice {
    Ok(rfd::FileDialog::new()
        .set_parent(window)
        .set_title(title)
        .pick_folder())
}

#[cfg(target_os = "linux")]
fn show(window: &WebviewWindow, title: &str) -> Choice {
    use gtk::prelude::{FileChooserExt, NativeDialogExt};
    let parent = window.gtk_window().map_err(|_| ())?;
    let picker = gtk::FileChooserNative::new(
        Some(title),
        Some(&parent),
        gtk::FileChooserAction::SelectFolder,
        Some("Select"),
        Some("Cancel"),
    );
    picker.set_local_only(true);
    picker.set_modal(true);
    let choice = if picker.run() == gtk::ResponseType::Accept {
        picker.filename().map(Some).ok_or(())
    } else {
        Ok(None)
    };
    picker.destroy();
    choice
}

#[cfg(not(any(windows, target_os = "linux")))]
fn show(_: &WebviewWindow, _: &str) -> Choice {
    Err(())
}

fn pick(app: &AppHandle, title: &'static str) -> Choice {
    let window = app.get_webview_window("main").ok_or(())?;
    let port = app.try_state::<BackendPort>().ok_or(())?.0;
    let (send, receive) = mpsc::channel();
    app.run_on_main_thread(move || {
        let local = || window.url().is_ok_and(|url| allowed_navigation(&url, port));
        let answer = if local() {
            show(&window, title)
        } else {
            Err(())
        };
        let _ = send.send(if local() { answer } else { Err(()) });
    })
    .map_err(|_| ())?;
    receive.recv().map_err(|_| ())?
}

fn next_request(reader: &mut impl BufRead) -> Option<(String, &'static str)> {
    let mut line = Vec::new();
    loop {
        line.clear();
        let count = reader
            .by_ref()
            .take(MAX_REQUEST)
            .read_until(b'\n', &mut line)
            .ok()?;
        if count == 0 {
            return None;
        }
        if line.last() != Some(&b'\n') {
            reader.skip_until(b'\n').ok()?;
            continue;
        }
        if let Some(message) = request(&line) {
            return Some(message);
        }
    }
}

pub(super) fn listen(app: AppHandle, mut reader: impl BufRead) {
    while let Some((id, title)) = next_request(&mut reader) {
        let response = reply(&id, pick(&app, title));
        // Never hold the backend lock while a user is choosing a folder.
        let Some(state) = app.try_state::<RunningBackend>() else {
            break;
        };
        let Ok(mut slot) = state.lock() else { break };
        let Some(pipe) = slot.as_mut().and_then(|b| b.stdin.as_mut()) else {
            break;
        };
        if writeln!(pipe, "{response}")
            .and_then(|_| pipe.flush())
            .is_err()
        {
            break;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    const ID: &str = "0123456789abcdef0123456789abcdef";

    #[test]
    fn only_accepts_known_folder_requests() {
        let mut value = json!({"type":"pickDirectory","id":ID,"target":"vault"});
        assert_eq!(
            request(value.to_string().as_bytes()).unwrap().1,
            "Choose Markdown vault"
        );
        for (key, bad) in [
            ("type", "other"),
            ("id", "invalid"),
            ("id", "0123456789abcdef0123456789abcdeZ"),
            ("target", "file"),
            ("path", "arbitrary"),
        ] {
            let mut altered = value.clone();
            altered[key] = json!(bad);
            assert!(request(altered.to_string().as_bytes()).is_none());
        }
        value["target"] = json!("root");
        let text = format!("unrelated\n{}{value}\n{value}\n", "x".repeat(1024));
        let mut stream = Cursor::new(text);
        assert_eq!(
            next_request(&mut stream),
            Some((ID.to_owned(), "Choose project folder"))
        );
        assert!(next_request(&mut stream).is_none());
    }

    #[test]
    fn cancellation_and_invalid_paths_are_distinct() {
        assert_eq!(
            reply(ID, Ok(None)),
            json!({"type":"directoryPicked","id":ID,"path":null})
        );
        let failure = json!({"type":"directoryPicked","id":ID,"error":true});
        assert_eq!(reply(ID, Err(())), failure);
        assert_eq!(reply(ID, Ok(Some(PathBuf::from("relative")))), failure);
        let folder = std::env::temp_dir();
        assert_eq!(
            reply(ID, Ok(Some(folder.clone())))["path"],
            folder.to_str().unwrap()
        );
    }
}
