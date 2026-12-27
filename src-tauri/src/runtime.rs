use crate::installer;
use semver::Version;
use serde::{Deserialize, Serialize};
use std::{
    env, fs,
    path::{Path, PathBuf},
};
use tempfile::NamedTempFile;

#[cfg(test)]
mod tests;

pub const SDK: &str = "@earendil-works/pi-coding-agent";

pub struct Paths {
    pub data: PathBuf,
    pub root: PathBuf,
    pub node: PathBuf,
    pub npm: PathBuf,
    pub script: PathBuf,
}

impl Paths {
    pub fn new(data: PathBuf, bin: &Path, resources: &Path) -> Self {
        Self {
            root: data.join(if cfg!(debug_assertions) {
                "pi-runtime-dev"
            } else {
                "pi-runtime"
            }),
            data,
            node: bin.join("pine-node"),
            npm: resources.join("npm"),
            script: resources.join("bridge/bridge/main.js"),
        }
    }
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum Source {
    Existing,
    Managed,
    Development,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct Runtime {
    pub source: Source,
    pub version: Version,
    pub path: PathBuf,
}

impl Runtime {
    fn read(source: Source, path: &Path) -> Result<Self, String> {
        #[derive(Deserialize)]
        struct Manifest {
            name: String,
            version: Version,
        }
        let file = fs::read(path.join("package.json"))
            .map_err(|e| format!("Cannot read Pi installation: {e}"))?;
        let pkg: Manifest =
            serde_json::from_slice(&file).map_err(|e| format!("Invalid Pi installation: {e}"))?;
        if pkg.name != SDK {
            return Err("Not a Pi SDK installation.".into());
        }
        Ok(Self {
            source,
            version: pkg.version,
            path: path.to_owned(),
        })
    }
}

fn installed(root: &Path) -> Option<PathBuf> {
    let version = fs::read_to_string(root.join("current-version")).ok()?;
    let version = Version::parse(version.trim()).ok()?;
    Some(
        root.join("releases")
            .join(version.to_string())
            .join("node_modules")
            .join(SDK),
    )
}

// Read the official installer's pointer first, then common global npm layouts.
// Do not source shell startup files, run `pi`/`npm`, or change the agent's PATH.
pub fn discover(home: &Path) -> Vec<(Source, PathBuf)> {
    if cfg!(debug_assertions) {
        return vec![(
            Source::Development,
            Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("../node_modules")
                .join(SDK),
        )];
    }
    let mut candidates = Vec::new();
    let mut add = |path: PathBuf| {
        if !candidates.iter().any(|(_, p)| p == &path) {
            candidates.push((Source::Existing, path));
        }
    };
    for root in env::var_os("PI_MANAGED_INSTALL_ROOT")
        .map(PathBuf::from)
        .into_iter()
        .chain([home.join(".pi/agent/install")])
    {
        if root.is_absolute() {
            if let Some(path) = installed(&root) {
                add(path);
            }
        }
    }
    let path = env::var_os("PATH").unwrap_or_default();
    for bin in env::split_paths(&path).chain([
        home.join(".local/bin"),
        home.join(".npm-global/bin"),
        home.join(".local/share/fnm/aliases/default/bin"),
        PathBuf::from("/opt/homebrew/bin"),
        PathBuf::from("/usr/local/bin"),
    ]) {
        if !bin.is_absolute() {
            continue;
        }
        if let Ok(cli) = bin.join("pi").canonicalize() {
            if let Some(dir) = cli.ancestors().find(|dir| dir.ends_with(SDK)) {
                add(dir.to_owned());
            }
        }
        let global = bin.join("../lib/node_modules").join(SDK);
        if let Ok(dir) = global.canonicalize() {
            add(dir);
        }
    }
    candidates
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
pub struct Selection {
    pub current: Option<Runtime>,
    pub previous: Option<Runtime>,
}

impl Selection {
    pub fn save(&self, paths: &Paths) -> Result<(), String> {
        let file = NamedTempFile::new_in(&paths.root).map_err(|e| e.to_string())?;
        serde_json::to_writer(file.as_file(), self).map_err(|e| e.to_string())?;
        file.as_file().sync_all().map_err(|e| e.to_string())?;
        file.persist(paths.root.join("active.json"))
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    fn load(paths: &Paths) -> Result<Self, String> {
        match fs::read(paths.root.join("active.json")) {
            Ok(bytes) => serde_json::from_slice(&bytes)
                .map_err(|_| "Pine could not read its Pi runtime selection.".into()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Self::default()),
            Err(e) => Err(e.to_string()),
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Action {
    Start,
    Install,
    Rollback,
}

#[derive(Serialize, Debug)]
pub struct Status {
    pub source: Option<Source>,
    pub version: Option<Version>,
    pub rollback: Option<Version>,
    pub notice: Option<String>,
}

impl Status {
    fn new(state: Selection, notice: Option<String>) -> Self {
        Self {
            source: state.current.as_ref().map(|r| r.source),
            version: state.current.map(|r| r.version),
            rollback: state.previous.map(|r| r.version),
            notice,
        }
    }
}

// Activation is the only commit point: a live, verified bridge and the new
// selection replace the old pair together, under the same lock as sends.
pub fn change(
    paths: &Paths,
    action: Action,
    expected: Option<Version>,
    existing: Vec<(Source, PathBuf)>,
    mut activate: impl FnMut(&Selection) -> Result<(), String>,
) -> Result<Status, String> {
    fs::create_dir_all(&paths.root).map_err(|e| e.to_string())?;
    let lock = fs::File::create(paths.root.join("update.lock")).map_err(|e| e.to_string())?;
    lock.try_lock()
        .map_err(|_| "A Pi runtime change is already in progress.")?;
    let mut notice = None;
    let saved = Selection::load(paths).unwrap_or_else(|error| {
        notice = Some(error);
        Selection::default()
    });
    let mut select = |runtime: Runtime, previous: Option<Runtime>| {
        let next = Selection {
            current: Some(runtime),
            previous,
        };
        activate(&next)?;
        Ok::<_, String>(next)
    };
    match action {
        Action::Install => {
            let release = installer::latest()?;
            if expected.is_some_and(|version| version != release.version) {
                return Err("A newer Pi release was published. Check for updates again.".into());
            }
            let stage = installer::install(paths, &release)?;
            let runtime = Runtime::read(
                Source::Managed,
                &stage.path().join("node_modules").join(SDK),
            )?;
            if runtime.version != release.version {
                return Err("Installed Pi version mismatch.".into());
            }
            let next = select(runtime, saved.current)?;
            let _ = stage.keep();
            Ok(Status::new(next, None))
        }
        Action::Rollback => {
            let previous = saved.previous.ok_or("No previous working Pi runtime.")?;
            let next = select(previous, saved.current)?;
            Ok(Status::new(next, None))
        }
        Action::Start => {
            let mut candidates = Vec::new();
            let managed = saved
                .current
                .as_ref()
                .is_some_and(|r| r.source == Source::Managed);
            let discovered = existing
                .into_iter()
                .map(|(source, path)| Runtime::read(source, &path));
            let known = saved.current.iter().chain(&saved.previous).cloned().map(Ok);
            if managed {
                candidates.extend(known);
                candidates.extend(discovered);
            } else {
                candidates.extend(discovered);
                candidates.extend(known);
            }
            let mut tried = Vec::new();
            for candidate in candidates {
                let runtime = match candidate {
                    Ok(r) => r,
                    Err(error) => {
                        notice.get_or_insert(error);
                        continue;
                    }
                };
                if tried.contains(&runtime) {
                    continue;
                }
                tried.push(runtime.clone());
                let previous = if Some(&runtime) == saved.current.as_ref() {
                    saved.previous.clone()
                } else if notice.is_none() {
                    // The user upgraded an external Pi installation between launches.
                    saved.current.clone()
                } else {
                    None // Never offer a failed candidate for rollback.
                };
                match select(runtime, previous) {
                    Ok(state) => return Ok(Status::new(state, notice)),
                    Err(error) => {
                        notice.get_or_insert(error);
                    }
                }
            }
            Ok(Status::new(Selection::default(), notice))
        }
    }
}
