use super::*;
use crate::bridge::{self, Bridge};
use serde_json::{json, Value};
use std::{os::unix::fs::symlink, sync::mpsc, time::Duration};
use tauri::ipc::Channel;

fn paths(data: &Path) -> Paths {
    let exe = env::current_exe().unwrap();
    let debug = exe.parent().unwrap().parent().unwrap();
    Paths::new(data.to_owned(), debug, debug)
}

fn development() -> Runtime {
    Runtime::read(
        Source::Development,
        &Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../node_modules")
            .join(SDK),
    )
    .unwrap()
}

fn activate(
    bridge: &Bridge,
    paths: &Paths,
    next: &Selection,
    events: Channel<String>,
) -> Result<(), String> {
    let mut node = bridge::command(paths, next.current.as_ref().unwrap());
    node.env_clear()
        .env("PATH", "/usr/bin:/bin")
        .env("HOME", &paths.data);
    bridge.activate(paths, next, node, events)
}

fn channel() -> (Channel<String>, mpsc::Receiver<Value>) {
    let (tx, rx) = mpsc::channel();
    let events = Channel::new(move |payload| {
        let message: String = payload.deserialize().unwrap();
        tx.send(serde_json::from_str(&message).unwrap()).unwrap();
        Ok(())
    });
    (events, rx)
}

fn request(bridge: &Bridge, replies: &mpsc::Receiver<Value>, method: &str) -> Value {
    bridge
        .send(json!({"seq":1, "method":method, "input":null}).to_string())
        .unwrap();
    let reply = replies.recv_timeout(Duration::from_secs(15)).unwrap();
    assert_eq!(reply["type"], "reply", "{reply}");
    assert!(reply["error"].is_null(), "{reply}");
    reply["result"].clone()
}

#[test]
fn private_node_never_overrides_project_shell_node() {
    use std::os::unix::fs::PermissionsExt;
    let home = tempfile::tempdir().unwrap();
    let paths = paths(home.path());
    let sdk = development();
    let command = bridge::command(&paths, &sdk);
    assert_eq!(command.get_program(), paths.node);
    assert!(command.get_envs().all(|(key, _)| key != "PATH"));
    let project_node = home.path().join("node");
    fs::write(&project_node, "#!/bin/sh\necho project-node\n").unwrap();
    fs::set_permissions(&project_node, fs::Permissions::from_mode(0o755)).unwrap();
    for (path, expected) in [
        ("/usr/bin:/bin".to_owned(), "absent"),
        (
            format!("{}:/usr/bin:/bin", home.path().display()),
            "project-node",
        ),
    ] {
        let output = std::process::Command::new(&paths.node)
            .env_clear().env("HOME", home.path()).env("PATH", path).current_dir(home.path())
            .args(["--input-type=module", "-e", r#"
                import { pathToFileURL } from 'node:url'
                const { pi } = await import(pathToFileURL(process.argv[1]))
                const shell = pi.createBashTool(process.cwd())
                const out = await shell.execute('probe', {command: 'if command -v node >/dev/null; then node -v; else echo absent; fi'})
                console.log(out.content[0].text.trim())
            "#]).arg(paths.script.with_file_name("sdk.js")).arg(&sdk.path).arg(&paths.npm).output().unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        assert_eq!(String::from_utf8_lossy(&output.stdout).trim(), expected);
    }
}

#[test]
fn missing_then_discover_cli_without_writing_to_it() {
    let home = tempfile::tempdir().unwrap();
    let paths = paths(home.path());
    let status = change(&paths, Action::Start, None, vec![], |_| unreachable!()).unwrap();
    assert_eq!(status.version, None);
    let cli = home.path().join(".pi/agent/install");
    fs::create_dir_all(&cli).unwrap();
    let pointer = cli.join("current-version");
    fs::write(&pointer, "../malicious").unwrap();
    assert!(installed(&cli).is_none());
    let sdk = development();
    fs::write(&pointer, sdk.version.to_string()).unwrap();
    let dir = installed(&cli).unwrap();
    fs::create_dir_all(dir.parent().unwrap()).unwrap();
    symlink(&sdk.path, &dir).unwrap();
    let bridge = Bridge::default();
    let (events, replies) = channel();
    let status = change(
        &paths,
        Action::Start,
        None,
        vec![(Source::Existing, dir)],
        |next| activate(&bridge, &paths, next, events.clone()),
    )
    .unwrap();
    assert_eq!(status.source, Some(Source::Existing), "{status:?}");
    assert_eq!(request(&bridge, &replies, "list"), json!([]));
    assert_eq!(
        fs::read_to_string(pointer).unwrap(),
        sdk.version.to_string()
    );
}

#[test]
fn upgrade_and_rollback_restart_bridge_preserving_pi_data() {
    let home = tempfile::tempdir().unwrap();
    let paths = paths(home.path());
    let profile = home.path().join(".pi/agent");
    fs::create_dir_all(profile.join("sessions")).unwrap();
    let files = [
        ("settings.json", r#"{"defaultThinkingLevel":"low"}"#),
        ("auth.json", "{}"),
        ("sessions/marker", "untouched"),
    ];
    for (file, contents) in files {
        fs::write(profile.join(file), contents).unwrap();
    }

    // Simulate a second compatible release without downloading or editing Pi.
    let sdk = development();
    let newer = home.path().join("new-release");
    fs::create_dir(&newer).unwrap();
    symlink(
        sdk.path.parent().unwrap().parent().unwrap(),
        newer.join("node_modules"),
    )
    .unwrap();
    fs::write(
        newer.join("package.json"),
        json!({"name":SDK,"version":"99.0.0","main":"index.mjs"}).to_string(),
    )
    .unwrap();
    fs::write(
        newer.join("index.mjs"),
        r#"export * from '@earendil-works/pi-coding-agent'
           import { SessionManager as Base } from '@earendil-works/pi-coding-agent'
           export const VERSION = '99.0.0'
           export class SessionManager extends Base {
             static async listAll(dir) {
               if (!dir) throw new Error('Unexpected scan of Pi CLI history')
               return [{ id: 'pine-task-' + crypto.randomUUID(), name: 'new-worker',
                 path: '/fixture', cwd: '/', modified: new Date() }]
             }
           }"#,
    )
    .unwrap();
    let bridge = Bridge::default();
    let (events, replies) = channel();
    let run = |action, entries| {
        change(&paths, action, None, entries, |selection| {
            activate(&bridge, &paths, selection, events.clone())
        })
        .unwrap()
    };
    let original = run(Action::Start, vec![(Source::Existing, sdk.path)]);
    let upgrade = run(Action::Start, vec![(Source::Existing, newer)]);
    assert_eq!(upgrade.rollback, original.version);
    assert_eq!(request(&bridge, &replies, "catalog")["version"], "99.0.0");
    assert_eq!(request(&bridge, &replies, "list")[0]["title"], "new-worker");
    let restored = run(Action::Rollback, vec![]);
    assert_eq!(restored.version, original.version);
    assert_eq!(request(&bridge, &replies, "list"), json!([]));
    assert_eq!(
        request(&bridge, &replies, "catalog")["version"],
        sdk.version.to_string()
    );
    for (file, contents) in files {
        assert_eq!(fs::read_to_string(profile.join(file)).unwrap(), contents);
    }
}

#[test]
fn failed_activation_keeps_live_bridge_and_recovers_after_restart() {
    let home = tempfile::tempdir().unwrap();
    let paths = paths(home.path());
    fs::create_dir_all(&paths.root).unwrap();
    let bridge = Bridge::default();
    let (events, replies) = channel();
    let good = development();
    let active = Selection {
        current: Some(good.clone()),
        previous: None,
    };
    activate(&bridge, &paths, &active, events.clone()).unwrap();
    let broken = paths.root.join("broken");
    fs::create_dir_all(&broken).unwrap();
    let manifest = broken.join("package.json");
    fs::write(
        &manifest,
        json!({"name": SDK, "version":"2.0.0", "engines":{"node":">=99"}}).to_string(),
    )
    .unwrap();
    let next = Selection {
        current: Some(Runtime::read(Source::Managed, &broken).unwrap()),
        previous: Some(good.clone()),
    };
    let error = activate(&bridge, &paths, &next, events.clone()).unwrap_err();
    assert!(error.contains("requires Node.js >=99"), "{error}");
    fs::write(
        &manifest,
        json!({"name": SDK, "version":"2.0.0", "main":"index.mjs"}).to_string(),
    )
    .unwrap();
    fs::write(broken.join("index.mjs"), "export const VERSION = '2.0.0'").unwrap();
    symlink(
        good.path.parent().unwrap().parent().unwrap(),
        broken.join("node_modules"),
    )
    .unwrap();
    let error = activate(&bridge, &paths, &next, events.clone()).unwrap_err();
    assert!(error.contains("SDK features"), "{error}");
    assert_eq!(Selection::load(&paths).unwrap(), active);
    assert_eq!(
        request(&bridge, &replies, "catalog")["version"],
        good.version.to_string()
    );
    next.save(&paths).unwrap(); // Simulate a release damaged since the last launch.
    let status = change(&paths, Action::Start, None, vec![], |state| {
        activate(&bridge, &paths, state, events.clone())
    })
    .unwrap();
    assert!(status.notice.is_some());
    assert_eq!(Selection::load(&paths).unwrap(), active);
    assert_eq!(request(&bridge, &replies, "list"), json!([]));
}

#[test]
fn agent_started_during_update_prevents_commit() {
    let home = tempfile::tempdir().unwrap();
    let paths = paths(home.path());
    fs::create_dir_all(&paths.root).unwrap();
    let bridge = Bridge::default();
    let active = Selection {
        current: Some(development()),
        previous: None,
    };
    let (events, replies) = channel();
    let mut node = std::process::Command::new(&paths.node);
    node.env_clear()
        .env("HOME", &paths.data)
        .arg("-e")
        .arg(format!(
            r#"
        console.log('pine:{{"type":"ready","version":"{}"}}');
        process.stdin.on('data', () => console.log('pine:{{"type":"status","text":"running"}}'));
    "#,
            active.current.as_ref().unwrap().version
        ));
    bridge
        .activate(&paths, &active, node, events.clone())
        .unwrap();
    bridge.idle().unwrap();
    bridge
        .send(r#"{"method":"prompt","seq":1}"#.into())
        .unwrap();
    let next = Selection {
        current: active.current.clone(),
        previous: active.current.clone(),
    };
    assert!(activate(&bridge, &paths, &next, events)
        .unwrap_err()
        .contains("busy"));
    assert_eq!(Selection::load(&paths).unwrap(), active);
    assert_eq!(
        replies.recv_timeout(Duration::from_secs(1)).unwrap()["text"],
        "running"
    );
    assert!(bridge.idle().is_err());
}

// Launch the actual signed GUI, not the developer executable. The webview's
// startup IPC creates the lock, then replaces active.json only after readiness.
fn launch_app(home: &Path, paths: &Paths) {
    use std::os::unix::fs::MetadataExt;
    let lock = paths.root.join("update.lock");
    let _ = fs::remove_file(&lock);
    let active = paths.root.join("active.json");
    let inode = || active.metadata().ok().map(|m| m.ino());
    let before = inode();
    let mut app = std::process::Command::new(paths.node.with_file_name("pine"))
        .env_clear()
        .env("HOME", home)
        .env("CFFIXED_USER_HOME", home)
        .env("PI_CODING_AGENT_DIR", home.join(".pi/agent"))
        .env("PI_OFFLINE", "1")
        .env("PATH", "/usr/bin:/bin")
        .current_dir(home)
        .spawn()
        .unwrap();
    for _ in 0..150 {
        std::thread::sleep(Duration::from_millis(100));
        if lock.exists() && (before.is_none() || inode() != before) {
            break;
        }
    }
    std::thread::sleep(Duration::from_secs(1));
    let running = app.try_wait().unwrap().is_none();
    let _ = app.kill();
    let _ = app.wait();
    assert!(
        running && lock.exists(),
        "Pine.app did not initialize the runtime UI"
    );
    if before.is_some() {
        assert_ne!(
            inode(),
            before,
            "Pine.app did not activate the installed SDK"
        );
    } else {
        assert!(!active.exists(), "fresh launch should await approval");
    }
}

#[test]
#[ignore = "requires npm run build and live pi.dev/npm registry access"]
fn packaged_install_upgrade_and_rollback_without_system_node() {
    let home = tempfile::tempdir().unwrap();
    let app =
        Path::new(env!("CARGO_MANIFEST_DIR")).join("target/release/bundle/macos/Pine.app/Contents");
    let data = home
        .path()
        .join("Library/Application Support/app.pine.desktop");
    let mut paths = Paths::new(data.clone(), &app.join("MacOS"), &app.join("Resources"));
    paths.root = data.join("pi-runtime");
    assert!(!app.join("Resources/bridge/node_modules").exists());
    launch_app(home.path(), &paths);
    let bridge = Bridge::default();
    let (events, replies) = channel();
    let install = |action| {
        change(&paths, action, None, vec![], |state| {
            activate(&bridge, &paths, state, events.clone())
        })
    };
    let status = install(Action::Install).unwrap();
    assert_eq!(status.source, Some(Source::Managed));
    let first = Selection::load(&paths).unwrap().current.unwrap();
    let catalog = request(&bridge, &replies, "catalog");
    assert_eq!(catalog["version"], first.version.to_string());
    assert_eq!(catalog["models"], json!([]));
    assert_eq!(request(&bridge, &replies, "list"), json!([]));

    // The signed bridge can set up a provider without a CLI or a real provider request.
    let send = |seq: u64, method: &str, input: Value| {
        bridge
            .send(json!({"seq":seq, "method":method, "input":input}).to_string())
            .unwrap();
    };
    let account = |method: &str| json!({"id":"test", "provider":"openai", "method":method});
    let recv = || replies.recv_timeout(Duration::from_secs(15)).unwrap();
    send(2, "account", account("api_key"));
    let step = recv();
    assert_eq!(step["prompt"]["type"], "secret");
    assert!(bridge.idle().is_err());
    send(
        3,
        "answerLogin",
        json!({"id":"test", "step":step["prompt"]["step"], "value":"test-only-key"}),
    );
    loop {
        let event = recv();
        assert!(!event.to_string().contains("test-only-key"));
        assert!(event["error"].is_null());
        if event["seq"] == 2 {
            assert_eq!(event["result"], true);
            break;
        }
    }
    let catalog = request(&bridge, &replies, "catalog");
    assert!(!catalog["models"].as_array().unwrap().is_empty());
    assert!(!catalog.to_string().contains("test-only-key"));
    send(4, "account", account("disconnect"));
    assert_eq!(recv()["result"], true);
    assert_eq!(request(&bridge, &replies, "catalog")["models"], json!([]));
    install(Action::Install).unwrap();
    let second = Selection::load(&paths).unwrap();
    assert_ne!(second.current.as_ref().unwrap().path, first.path);
    assert_eq!(second.previous, Some(first.clone()));
    install(Action::Rollback).unwrap();
    assert_eq!(Selection::load(&paths).unwrap().current, Some(first));
    assert_eq!(request(&bridge, &replies, "list"), json!([]));
    drop(bridge);
    launch_app(home.path(), &paths);
}
