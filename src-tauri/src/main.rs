#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod bridge;
mod installer;
mod runtime;

use bridge::Bridge;
use runtime::{Action, Paths, Status};
use semver::Version;
use std::env;
use tauri::{ipc::Channel, AppHandle, Manager, State};

#[tauri::command]
async fn change_runtime(
    app: AppHandle,
    events: Channel<String>,
    action: Action,
    expected: Option<Version>,
    state: State<'_, Bridge>,
) -> Result<Status, String> {
    let bridge = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let data = app.path().app_data_dir().map_err(|e| e.to_string())?;
        let resources = app.path().resource_dir().map_err(|e| e.to_string())?;
        let exe = env::current_exe().map_err(|e| e.to_string())?;
        let mut paths = Paths::new(data, exe.parent().unwrap(), &resources);
        if cfg!(debug_assertions) {
            paths.script = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("../bridge-dist/bridge/main.js");
        }
        bridge.idle()?;
        let existing = match action {
            Action::Start => runtime::discover(&app.path().home_dir().map_err(|e| e.to_string())?),
            _ => Vec::new(),
        };
        runtime::change(&paths, action, expected, existing, |next| {
            let node = bridge::command(&paths, next.current.as_ref().unwrap());
            bridge.activate(&paths, next, node, events.clone())
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn check_pi(current: Option<Version>) -> Result<(Version, bool), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let latest = installer::latest()?.version;
        let newer = current.is_none_or(|v| latest > v);
        Ok((latest, newer))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
fn send_bridge(message: String, state: State<Bridge>) -> Result<(), String> {
    state.send(message)
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .manage(Bridge::default())
        .invoke_handler(tauri::generate_handler![
            change_runtime,
            check_pi,
            send_bridge
        ])
        .run(tauri::generate_context!())
        .expect("could not run Pine");
}
