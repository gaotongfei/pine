use crate::runtime::{Paths, SDK};
use semver::Version;
use serde::Deserialize;
use serde_json::Value;
use std::{fs, path::Path, process::Command};
use tempfile::TempDir;

#[cfg(test)]
mod tests;

const RELEASES: &str = "https://pi.dev/api/installer/releases";

#[derive(Deserialize)]
pub struct Release {
    pub version: Version,
    packages: Vec<Package>,
}

#[derive(Deserialize)]
struct Package {
    name: String,
    version: Version,
    tarball: String,
    integrity: String,
}

fn download<T: serde::de::DeserializeOwned>(file: &str) -> Result<T, String> {
    if std::env::var_os("PI_OFFLINE").is_some() {
        return Err("Pi is in offline mode.".into());
    }
    // macOS ships curl. Ignore ~/.curlrc and never follow a redirect to another host.
    let output = Command::new("/usr/bin/curl")
        .env_clear()
        .args([
            "-q",
            "-fsS",
            "--max-time",
            "20",
            "--max-filesize",
            "4000000",
        ])
        .arg(format!("{RELEASES}/{file}"))
        .output()
        .map_err(|e| e.to_string())?;
    if !output.status.success() {
        return Err(format!(
            "Could not reach pi.dev. {}",
            String::from_utf8_lossy(&output.stderr).trim()
        ));
    }
    serde_json::from_slice(&output.stdout).map_err(|e| format!("Invalid Pi release metadata: {e}"))
}

pub fn latest() -> Result<Release, String> {
    download("latest")
}

// The official installer pins transitive packages in the lockfile. Pi publishes
// its own tarball hashes separately in the release manifest. Give npm both.
fn verify(release: &Release, package: &Value, lock: &mut Value) -> Result<(), String> {
    let version = release.version.to_string();
    let root = &lock["packages"][""];
    if lock["lockfileVersion"] != 3
        || lock["version"] != version
        || [package, root]
            .iter()
            .any(|p| p["version"] != version || p["dependencies"][SDK] != version)
        || lock["packages"][format!("node_modules/{SDK}")]["version"] != version
    {
        return Err(format!("Pi {version} installer files disagree."));
    }
    let entries = lock["packages"]
        .as_object_mut()
        .ok_or("Missing Pi lockfile packages")?;
    for (path, entry) in entries.iter_mut().filter(|(key, _)| !key.is_empty()) {
        let url = entry["resolved"].as_str().unwrap_or_default();
        if !url.starts_with("https://registry.npmjs.org/")
            || !path.starts_with("node_modules/")
            || path.split('/').any(|part| part == "..")
        {
            return Err(format!("Untrusted package in Pi lockfile: {path}"));
        }
        let name = path.rsplit("node_modules/").next().unwrap();
        if name.starts_with("@earendil-works/") {
            let artifact = release
                .packages
                .iter()
                .find(|p| p.name == name && p.version == release.version && p.tarball == url)
                .ok_or_else(|| format!("Pi {version} did not publish {name}."))?;
            if entry["version"] != version
                || (!entry["integrity"].is_null() && entry["integrity"] != artifact.integrity)
            {
                return Err(format!("Pi integrity mismatch: {name}"));
            }
            entry["integrity"] = Value::String(artifact.integrity.clone());
        }
        let integrity = entry["integrity"].as_str().unwrap_or_default();
        let digest = integrity
            .strip_prefix("sha512-")
            .and_then(|s| s.strip_suffix("=="));
        if !digest.is_some_and(|s| {
            s.len() == 86
                && s.bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'/'))
        }) {
            return Err(format!("Missing SHA-512 integrity: {path}"));
        }
    }
    Ok(())
}

fn npm(paths: &Paths, stage: &Path) -> Result<(), String> {
    let output = Command::new(&paths.node)
        .arg(paths.npm.join("bin/npm-cli.js"))
        .args([
            "ci",
            "--ignore-scripts",
            "--omit=dev",
            "--include=optional",
            "--engine-strict",
            "--no-fund",
            "--no-audit",
            "--loglevel=error",
            "--progress=false",
            "--fetch-retries=1",
            "--fetch-timeout=30000",
            "--registry=https://registry.npmjs.org/",
        ])
        .current_dir(stage)
        .env_clear()
        .env("HOME", paths.root.join("npm"))
        .env("PATH", "/usr/bin:/bin")
        .env("NPM_CONFIG_GLOBALCONFIG", "/dev/null")
        .output()
        .map_err(|e| format!("Could not run Pine’s private npm: {e}"))?;
    if !output.status.success() {
        let error = String::from_utf8_lossy(&output.stderr);
        let reason = if error.contains("EBADENGINE") {
            "This Pi release requires a different Node.js version. Update Pine first."
        } else {
            "Pi installation failed."
        };
        return Err(format!(
            "{reason} {}",
            error.trim().chars().take(600).collect::<String>()
        ));
    }
    Ok(())
}

pub fn install(paths: &Paths, release: &Release) -> Result<TempDir, String> {
    let version = &release.version;
    let package = download(&format!("{version}/package.json"))?;
    let mut lock = download(&format!("{version}/package-lock.json"))?;
    verify(release, &package, &mut lock)?;
    let releases = paths.root.join("releases");
    fs::create_dir_all(&releases).map_err(|e| e.to_string())?;
    // Keep the final path stable for the candidate bridge. Only the atomic
    // selection file makes this directory live. TempDir removes failed installs.
    let stage = tempfile::Builder::new()
        .prefix(&format!("{version}-"))
        .tempdir_in(releases)
        .map_err(|e| e.to_string())?;
    for (name, value) in [("package.json", package), ("package-lock.json", lock)] {
        fs::write(stage.path().join(name), value.to_string()).map_err(|e| e.to_string())?;
    }
    npm(paths, stage.path())?;
    Ok(stage)
}
