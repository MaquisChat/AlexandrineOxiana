use super::PREFS;
use serde_json::Value;
use std::{
    fs::{self, File, OpenOptions},
    io,
    os::unix::fs::OpenOptionsExt,
    path::Path,
};

pub(super) fn canonical_spelling(path: &Path) -> bool {
    path.canonicalize().is_ok_and(|real| real.as_os_str() == path.as_os_str())
}

pub(super) type SyncDirectory = fn(&Path) -> io::Result<()>;
pub(super) fn sync_directory(path: &Path) -> io::Result<()> {
    File::open(path)?.sync_all()
}

pub(super) fn save(data: &Path, prefs: &Value, sync: SyncDirectory) -> Result<(), &'static str> {
    const ERROR: &str = "DOWNLOAD_LOCATION_SETTINGS";
    let temp = data.join(format!(".download-{}", crate::token::new_token().map_err(|_| ERROR)?));
    let mut f = OpenOptions::new()
        .create_new(true)
        .write(true)
        .mode(0o600)
        .open(&temp)
        .map_err(|_| ERROR)?;
    let write = serde_json::to_writer(&mut f, prefs)
        .map_err(|_| ERROR)
        .and_then(|_| f.sync_all().map_err(|_| ERROR))
        .and_then(|_| fs::rename(&temp, data.join(PREFS)).map_err(|_| ERROR));
    if write.is_err() {
        let _ = fs::remove_file(temp);
    }
    write?;
    sync(data).map_err(|_| ERROR)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_replacement_directory_cannot_be_enrolled_under_a_trailing_slash_or_dot_alias() {
        let dir = std::env::temp_dir()
            .canonicalize()
            .unwrap()
            .join(crate::token::new_token().unwrap());
        let original = dir.join("downloads");
        fs::create_dir_all(&original).unwrap();
        fs::rename(&original, dir.join("detached")).unwrap();
        fs::create_dir(&original).unwrap();
        assert!(canonical_spelling(&original));
        for suffix in ["/", "/."] {
            let alias = format!("{}{suffix}", original.display());
            assert!(!canonical_spelling(Path::new(&alias)));
        }
        assert_eq!(fs::read_dir(&original).unwrap().count(), 0);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn post_rename_directory_sync_failure_is_reported_and_retry_uses_the_new_journal() {
        let dir = std::env::temp_dir().join(crate::token::new_token().unwrap());
        fs::create_dir(&dir).unwrap();
        let old = serde_json::json!({"selected":"old"});
        let new = serde_json::json!({"selected":"old","enrolling":"new"});
        save(&dir, &old, sync_directory).unwrap();
        let error = save(&dir, &new, |_| Err(io::Error::other("injected directory fsync failure")));
        assert_eq!(error, Err("DOWNLOAD_LOCATION_SETTINGS"));
        assert_eq!(
            serde_json::from_reader::<_, Value>(File::open(dir.join(PREFS)).unwrap()).unwrap(),
            new
        );
        save(&dir, &new, sync_directory).unwrap();
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 1);
        fs::remove_dir_all(dir).unwrap();
    }
}
