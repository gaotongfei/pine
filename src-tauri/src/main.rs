#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::{
    env, fs,
    io::{BufRead, BufReader, Write},
    path::PathBuf,
    process::{Command, Stdio},
    sync::{mpsc, Mutex},
    thread,
};
use tauri::{ipc::Channel, AppHandle, Manager, State};

type Bridge = Mutex<Option<mpsc::Sender<String>>>;

// Finder does not inherit the user's interactive shell PATH.
fn executable_path(home: PathBuf) -> std::ffi::OsString {
    let original = env::var_os("PATH").unwrap_or_default();
    let extra = [
        home.join(".local/share/pi-node/current/bin"),
        home.join(".local/share/fnm/aliases/default/bin"),
        home.join(".volta/bin"),
        home.join(".pi/agent/bin"),
        PathBuf::from("/opt/homebrew/bin"),
        PathBuf::from("/usr/local/bin"),
    ];
    env::join_paths(env::split_paths(&original).chain(extra)).unwrap_or(original)
}

#[tauri::command]
fn start_bridge(
    app: AppHandle,
    events: Channel<String>,
    state: State<Bridge>,
) -> Result<(), String> {
    let paths = app.path();
    let data = paths.app_data_dir().map_err(|err| err.to_string())?;
    fs::create_dir_all(&data).map_err(|err| err.to_string())?;
    let script = if cfg!(debug_assertions) {
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../bridge-dist/bridge/main.js")
    } else {
        paths
            .resource_dir()
            .map_err(|err| err.to_string())?
            .join("bridge/bridge/main.js")
    };
    let mut child = Command::new(env::var_os("PINE_NODE").unwrap_or_else(|| "node".into()))
        .arg(script)
        .current_dir(data)
        .env(
            "PATH",
            executable_path(paths.home_dir().map_err(|err| err.to_string())?),
        )
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .map_err(|err| format!("Could not start Pi. Install Node.js 22.19 or newer. {err}"))?;

    let mut input = child.stdin.take().unwrap();
    let output = child.stdout.take().unwrap();
    let (tx, rx) = mpsc::channel();
    *state.lock().unwrap() = Some(tx);
    // A webview reload drops the old sender. EOF tells the old bridge to abort and exit.
    thread::spawn(move || {
        for message in rx {
            if writeln!(input, "{message}").is_err() {
                break;
            }
        }
    });
    thread::spawn(move || {
        for line in BufReader::new(output).lines().map_while(Result::ok) {
            if let Some(payload) = line.strip_prefix("pine:") {
                if events.send(payload.to_owned()).is_err() {
                    break;
                }
            }
        }
        let _ = child.wait();
        let _ = events.send(r#"{"type":"fatal","error":"Pi stopped. Check your Pi and Node.js installation, then reload."}"#.into());
    });
    Ok(())
}

#[tauri::command]
fn send_bridge(message: String, state: State<Bridge>) -> Result<(), String> {
    state
        .lock()
        .unwrap()
        .as_ref()
        .ok_or("Pi is not connected")?
        .send(message)
        .map_err(|_| "Pi disconnected".to_owned())
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .manage(Bridge::default())
        .invoke_handler(tauri::generate_handler![start_bridge, send_bridge])
        .run(tauri::generate_context!())
        .expect("could not run Pine");
}
