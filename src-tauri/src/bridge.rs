use crate::runtime::{Paths, Runtime, Selection};
use serde::Deserialize;
use std::{
    collections::HashSet,
    io::{BufRead, BufReader, Write},
    process::{ChildStdout, Command, Stdio},
    sync::{mpsc, Arc, Mutex},
    thread,
    time::Duration,
};
use tauri::ipc::Channel;

struct Connection {
    pid: u32,
    input: mpsc::Sender<String>,
    pending: HashSet<u64>,
}

#[derive(Default, Clone)]
pub struct Bridge(Arc<Mutex<Option<Connection>>>);

#[derive(Deserialize)]
struct Request {
    seq: u64,
}

pub fn command(paths: &Paths, runtime: &Runtime) -> Command {
    let mut node = Command::new(&paths.node);
    node.arg(&paths.script)
        .arg(&runtime.path)
        .arg(&paths.npm)
        .current_dir(&paths.data)
        .env_remove("NODE_OPTIONS")
        .env_remove("NODE_PATH")
        .env_remove("PI_PACKAGE_DIR");
    node
}

fn ready(output: &mut BufReader<ChildStdout>, version: &str) -> Result<(), String> {
    for line in output.lines().map_while(Result::ok) {
        let Some(payload) = line.strip_prefix("pine:") else {
            continue;
        };
        let event: serde_json::Value = serde_json::from_str(payload).map_err(|e| e.to_string())?;
        if event["type"] == "ready" && event["version"] == version {
            return Ok(());
        }
        return Err(event["error"]
            .as_str()
            .unwrap_or("Pi SDK version mismatch.")
            .to_owned());
    }
    Err(format!("Pi {version} stopped before it was ready."))
}

fn idle(connection: &Option<Connection>) -> Result<(), String> {
    if connection.as_ref().is_some_and(|c| !c.pending.is_empty()) {
        return Err(
            "Pi is busy. Wait for agents and background requests to finish, then retry.".into(),
        );
    }
    Ok(())
}

impl Bridge {
    pub fn idle(&self) -> Result<(), String> {
        idle(&self.0.lock().unwrap())
    }

    pub fn send(&self, message: String) -> Result<(), String> {
        let request: Request = serde_json::from_str(&message).map_err(|e| e.to_string())?;
        let mut guard = self.0.lock().unwrap();
        let live = guard.as_mut().ok_or("Pi is not connected")?;
        live.input.send(message).map_err(|_| "Pi disconnected")?;
        live.pending.insert(request.seq);
        Ok(())
    }

    pub fn activate(
        &self,
        paths: &Paths,
        next: &Selection,
        mut node: Command,
        events: Channel<String>,
    ) -> Result<(), String> {
        let version = next.current.as_ref().unwrap().version.to_string();
        let mut child = node
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .map_err(|e| format!("Could not start Pine’s bundled Node.js: {e}"))?;
        let pid = child.id();
        let mut input = child.stdin.take().unwrap();
        let mut output = BufReader::new(child.stdout.take().unwrap());
        let (tx, rx) = mpsc::channel();
        thread::spawn(move || {
            let result = ready(&mut output, &version);
            let _ = tx.send(result.map(|_| output));
        });

        let (sender, messages) = mpsc::channel();
        let commit = || {
            let output = rx
                .recv_timeout(Duration::from_secs(25))
                .map_err(|_| "Pi took too long to start.")??;
            let mut guard = self.0.lock().unwrap();
            // A prompt may have started while the replacement was downloading.
            idle(&guard)?;
            if child.try_wait().map_err(|e| e.to_string())?.is_some() {
                return Err("Pi exited during startup.".to_owned());
            }
            next.save(paths)?;
            *guard = Some(Connection {
                pid,
                input: sender,
                pending: HashSet::new(),
            });
            Ok(output)
        };
        let output = match commit() {
            Ok(output) => output,
            Err(error) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(error);
            }
        };

        // Dropping a retired connection closes stdin. Never deliver its exit as
        // a failure of the new bridge, or let it complete a new request.
        thread::spawn(move || {
            for message in messages {
                if writeln!(input, "{message}").is_err() {
                    break;
                }
            }
        });
        let state = Arc::downgrade(&self.0);
        thread::spawn(move || {
            for line in output.lines().map_while(Result::ok) {
                let Some(payload) = line.strip_prefix("pine:") else {
                    continue;
                };
                let Some(state) = state.upgrade() else { break };
                let mut guard = state.lock().unwrap();
                let Some(live) = guard.as_mut().filter(|live| live.pid == pid) else {
                    break;
                };
                if let Ok(reply) = serde_json::from_str::<Request>(payload) {
                    live.pending.remove(&reply.seq);
                }
                drop(guard);
                if events.send(payload.to_owned()).is_err() {
                    break;
                }
            }
            if let Some(state) = state.upgrade() {
                let mut guard = state.lock().unwrap();
                if guard.as_ref().is_some_and(|live| live.pid == pid) {
                    *guard = None;
                    drop(guard);
                    let _ = events.send(
                        r#"{"type":"fatal","error":"Pi stopped. Retry or repair it in Settings."}"#
                            .into(),
                    );
                }
            }
            let _ = child.wait();
        });
        Ok(())
    }
}
