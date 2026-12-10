use super::*;

#[cfg(not(target_os = "macos"))]
#[test]
fn unsupported_has_no_preference_or_override() {
    let mut locations = Locations::open(PathBuf::from("/unused"));
    assert_eq!(locations.status().unwrap(), None);
    assert_eq!(locations.worker_descriptor(), None);
    assert_eq!(locations.select(Some("/unused")).unwrap(), None);
    assert_eq!(locations.select(None).unwrap(), None);
}

#[cfg(target_os = "macos")]
#[test]
fn persistence_pending_replacement_absence_symlinks_and_reset() {
    use std::os::unix::fs::symlink;
    let tmp = std::env::temp_dir()
        .canonicalize()
        .unwrap()
        .join(crate::token::new_token().unwrap());
    let data = tmp.join("app");
    let folder = tmp.join("downloads");
    std::fs::create_dir_all(data.join("settings")).unwrap();
    std::fs::create_dir(&folder).unwrap();
    let mut locations = Locations::open(data.clone());
    assert_eq!(locations.status().unwrap().unwrap()["custom"], false);
    let status = locations.select(folder.to_str()).unwrap().unwrap();
    assert_eq!(status["available"], true);
    assert_eq!(status["pending"], true);
    assert_eq!(locations.worker_descriptor(), None); // selection is pending until restart
    let mut restarted = Locations::open(data.clone());
    let original_descriptor = restarted.worker_descriptor();
    let descriptor: Value = serde_json::from_str(original_descriptor.as_ref().unwrap()).unwrap();
    assert_eq!(descriptor["mode"], "external");
    std::fs::rename(data.join("settings"), data.join("saved-settings")).unwrap();
    symlink(data.join("saved-settings"), data.join("settings")).unwrap();
    let refused: Value = serde_json::from_str(&Locations::open(data.clone()).worker_descriptor().unwrap()).unwrap();
    assert_eq!(refused, serde_json::json!({"mode":"unavailable","version":1}));
    std::fs::remove_file(data.join("settings")).unwrap();
    std::fs::rename(data.join("saved-settings"), data.join("settings")).unwrap();
    assert_eq!(descriptor["version"], 1);
    assert_eq!(descriptor["folder"], folder.to_str().unwrap());
    assert_eq!(descriptor["marker"].as_str().unwrap().len(), 64);
    assert_eq!(descriptor["volume"].as_str().unwrap().len(), 32);
    for key in ["root", "tools", "models"] {
        for field in ["inode", "birthSec", "birthNsec"] { assert!(descriptor[key][field].is_string()); }
    }
    assert_eq!(restarted.status().unwrap().unwrap()["pending"], false);
    let original = tmp.join("original");
    std::fs::rename(&folder, &original).unwrap();
    assert_eq!(restarted.status().unwrap().unwrap()["available"], false);
    assert!(!folder.exists());
    assert_eq!(Locations::open(data.clone()).worker_descriptor(), original_descriptor);
    std::fs::create_dir(&folder).unwrap();
    assert_eq!(restarted.status().unwrap().unwrap()["available"], false);
    assert!(restarted.select(folder.to_str()).is_err());
    for alias in [format!("{}/", folder.display()), format!("{}/.", folder.display())] {
        assert!(restarted.select(Some(&alias)).is_err());
    }
    let case_alias = tmp.join("DOWNLOADS");
    if case_alias.exists() {
        assert!(restarted.select(case_alias.to_str()).is_err());
    }
    assert_eq!(std::fs::read_dir(&folder).unwrap().count(), 0);
    std::fs::remove_dir(&folder).unwrap();
    symlink(&original, &folder).unwrap();
    assert_eq!(restarted.status().unwrap().unwrap()["available"], false);
    std::fs::remove_file(&folder).unwrap();
    std::fs::rename(&original, &folder).unwrap();
    assert_eq!(restarted.status().unwrap().unwrap()["available"], true);
    // Never replace a missing reserved directory or read through a substituted one.
    let tools = folder.join("tools");
    let held = folder.join("held");
    std::fs::rename(&tools, &held).unwrap();
    assert_eq!(restarted.status().unwrap().unwrap()["available"], false);
    assert!(!tools.exists());
    symlink(&held, &tools).unwrap();
    assert!(restarted.select(folder.to_str()).is_err());
    std::fs::remove_file(&tools).unwrap();
    std::fs::rename(&held, &tools).unwrap();
    // A byte change to the marker invalidates the choice.
    let marker = folder.join(".ao-download-location");
    let original_marker = std::fs::read(&marker).unwrap();
    std::fs::write(&marker, [b'z'; 64]).unwrap();
    assert_eq!(restarted.status().unwrap().unwrap()["available"], false);
    std::fs::write(&marker, original_marker).unwrap();
    assert_eq!(restarted.status().unwrap().unwrap()["available"], true);
    assert_eq!(restarted.select(None).unwrap().unwrap()["pending"], true);
    assert_eq!(restarted.worker_descriptor(), original_descriptor);
    assert_eq!(Locations::open(data.clone()).worker_descriptor(), None);
    assert_eq!(Locations::open(data.clone()).status().unwrap().unwrap()["custom"], false);
    std::fs::write(data.join(PREFS), b"{broken").unwrap();
    let mut damaged = Locations::open(data);
    assert_eq!(serde_json::from_str::<Value>(&damaged.worker_descriptor().unwrap()).unwrap(), serde_json::json!({"version":1,"mode":"unavailable"}));
    assert_eq!(
        damaged.status().unwrap().unwrap(),
        serde_json::json!({"folder": "", "available": false, "custom": true, "pending": false})
    );
    assert!(damaged.select(folder.to_str()).is_err());
    assert_eq!(damaged.select(None).unwrap().unwrap()["custom"], false);
    std::fs::remove_dir_all(tmp).unwrap();
}

#[cfg(target_os = "macos")]
#[test]
fn rejects_nonempty_library_and_app_private_directories_without_writing() {
    let tmp = std::env::temp_dir()
        .canonicalize()
        .unwrap()
        .join(crate::token::new_token().unwrap());
    let data = tmp.join("app");
    let private = data.join("private");
    let library = tmp.join("library");
    let nested = library.join("folder");
    let occupied = tmp.join("occupied");
    std::fs::create_dir_all(data.join("settings")).unwrap();
    for dir in [&private, &nested, &occupied] {
        std::fs::create_dir_all(dir).unwrap();
    }
    std::fs::write(library.join("library.json"), b"{}").unwrap();
    std::fs::write(occupied.join("unrelated"), b"keep").unwrap();
    let mut locations = Locations::open(data);
    for path in [&private, &nested, &occupied] {
        assert!(locations.select(path.to_str()).is_err());
        assert!(!path.join(".ao-download-location").exists());
        assert!(!path.join("tools").exists());
    }
    assert_eq!(std::fs::read(occupied.join("unrelated")).unwrap(), b"keep");
    std::fs::remove_dir_all(tmp).unwrap();
}
