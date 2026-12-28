use super::*;
use serde_json::json;

#[test]
fn verifies_official_metadata_and_supplies_missing_first_party_hashes() {
    let url =
        "https://registry.npmjs.org/@earendil-works/pi-coding-agent/-/pi-coding-agent-2.0.0.tgz";
    let hash = format!("sha512-{}==", "A".repeat(86));
    let release: Release = serde_json::from_value(json!({
        "version":"2.0.0", "packages":[{"name": SDK, "version":"2.0.0", "tarball":url, "integrity":hash}]
    })).unwrap();
    let root = json!({"version":"2.0.0", "dependencies":{SDK:"2.0.0"}});
    let path = format!("node_modules/{SDK}");
    let nested = "node_modules/@earendil-works/pi-ai/node_modules/dep";
    let mut lock = json!({"version":"2.0.0", "lockfileVersion":3, "packages":{
        "":root, (path.clone()):{"version":"2.0.0", "resolved":url},
        (nested):{"resolved":"https://registry.npmjs.org/dep/-/dep-1.0.0.tgz", "integrity": hash}
    }});
    verify(&release, &root, &mut lock).unwrap();
    assert_eq!(lock["packages"][&path]["integrity"], hash);
    for (key, field, bad) in [
        (&*path, "integrity", "sha512-invalid"),
        (&*path, "version", "2.0.1"),
        (nested, "resolved", "https://example.com/dep.tgz"),
        (nested, "integrity", ""),
        ("", "version", "2.1.0"),
    ] {
        let mut tampered = lock.clone();
        tampered["packages"][key][field] = json!(bad);
        assert!(verify(&release, &root, &mut tampered).is_err());
    }
}
