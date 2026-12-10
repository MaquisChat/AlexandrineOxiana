use super::{
    private::{canonical_spelling, save, sync_directory, SyncDirectory},
    Reply, PREFS,
};
use serde_json::{json, Value};
use std::{
    ffi::{CStr, CString, OsStr},
    fs::{self, File, OpenOptions},
    io::{Read, Write},
    mem::MaybeUninit,
    os::fd::{AsRawFd, FromRawFd},
    os::unix::{
        ffi::OsStrExt,
        fs::{MetadataExt, OpenOptionsExt},
    },
    path::{Component, Path, PathBuf},
};

const INVALID: &str = "INVALID_DOWNLOAD_FOLDER";
const SETTINGS: &str = "DOWNLOAD_LOCATION_SETTINGS";
const MARKER: &str = ".ao-download-location";
const DIR: i32 = libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC;
type Check<T> = Result<T, &'static str>;

fn name(s: &OsStr) -> Check<CString> {
    CString::new(s.as_bytes()).map_err(|_| INVALID)
}

fn open_at(parent: &File, child: &OsStr, flags: i32) -> Check<File> {
    let child = name(child)?;
    let fd = unsafe {
        libc::openat(
            parent.as_raw_fd(),
            child.as_ptr(),
            flags | libc::O_NOFOLLOW | libc::O_CLOEXEC,
            0o600,
        )
    };
    if fd < 0 {
        Err(INVALID)
    } else {
        Ok(unsafe { File::from_raw_fd(fd) })
    }
}

fn directory(parent: &File, child: &str) -> Check<File> {
    open_at(parent, OsStr::new(child), DIR)
}

fn not_library(dir: &File) -> Check<()> {
    let mut stat = MaybeUninit::<libc::stat>::uninit();
    for entry in [c"library.json", c"MOVED.json"] {
        let rc = unsafe { libc::fstatat(dir.as_raw_fd(), entry.as_ptr(), stat.as_mut_ptr(), libc::AT_SYMLINK_NOFOLLOW) };
        if rc == 0 || std::io::Error::last_os_error().raw_os_error() != Some(libc::ENOENT) {
            return Err(INVALID);
        }
    }
    Ok(())
}

fn root(folder: &Path, data: &Path) -> Check<File> {
    if folder.parent().is_none()
        || !folder.is_absolute()
        || data.starts_with(folder)
        || folder.starts_with(data)
        || !canonical_spelling(folder)
    {
        return Err(INVALID);
    }
    let private = fs::metadata(data).map_err(|_| INVALID)?;
    let mut dir = File::open("/").map_err(|_| INVALID)?;
    for part in folder.components() {
        match part {
            Component::RootDir => (),
            Component::Normal(component) => {
                not_library(&dir)?;
                dir = open_at(&dir, component, DIR)?;
                let here = dir.metadata().map_err(|_| INVALID)?;
                if (here.dev(), here.ino()) == (private.dev(), private.ino()) {
                    return Err(INVALID);
                }
            }
            _ => return Err(INVALID),
        }
    }
    not_library(&dir)?;
    let writable = unsafe { libc::faccessat(dir.as_raw_fd(), c".".as_ptr(), libc::W_OK | libc::X_OK, 0) };
    if writable != 0 {
        return Err(INVALID);
    }
    Ok(dir)
}

// Ask the open vnode for its display spelling. Unlike lexical path comparison this respects
// case-insensitive and normalization-insensitive filesystems.
fn canonical_key(dir: &File) -> Check<String> {
    let mut bytes = [0u8; libc::PATH_MAX as usize];
    if unsafe { libc::fcntl(dir.as_raw_fd(), libc::F_GETPATH, bytes.as_mut_ptr()) } < 0 {
        return Err(INVALID);
    }
    let path = CStr::from_bytes_until_nul(&bytes)
        .map_err(|_| INVALID)?
        .to_str()
        .map_err(|_| INVALID)?;
    if !Path::new(path).is_absolute() {
        return Err(INVALID);
    }
    Ok(path.to_owned())
}

fn writable_local(dir: &File) -> Check<()> {
    let mut stat = MaybeUninit::<libc::statfs>::uninit();
    if unsafe { libc::fstatfs(dir.as_raw_fd(), stat.as_mut_ptr()) } != 0 { return Err(INVALID); }
    let flags = unsafe { stat.assume_init().f_flags };
    if flags & libc::MNT_LOCAL as u32 == 0 || flags & libc::MNT_RDONLY as u32 != 0 { return Err(INVALID); }
    Ok(())
}

fn local_settings(data: &Path) -> Check<()> {
    let path = data.join("settings");
    if !canonical_spelling(&path) { return Err(SETTINGS); }
    let dir = OpenOptions::new().read(true).custom_flags(DIR).open(path).map_err(|_| SETTINGS)?;
    let stat = dir.metadata().map_err(|_| SETTINGS)?;
    if stat.uid() != unsafe { libc::geteuid() } || stat.mode() & 0o022 != 0 { return Err(SETTINGS); }
    writable_local(&dir)
}

fn volume(dir: &File) -> Check<String> {
    writable_local(dir)?;
    let fd = dir.as_raw_fd();
    // XNU uses this descriptor's mount vnode when volume attributes are requested.
    let mut attrs = libc::attrlist {
        bitmapcount: libc::ATTR_BIT_MAP_COUNT,
        reserved: 0,
        commonattr: 0,
        volattr: libc::ATTR_VOL_INFO | libc::ATTR_VOL_UUID,
        dirattr: 0,
        fileattr: 0,
        forkattr: 0,
    };
    let mut buf = [0u8; 20];
    let rc = unsafe {
        libc::fgetattrlist(
            fd,
            (&mut attrs as *mut libc::attrlist).cast(),
            buf.as_mut_ptr().cast(),
            buf.len(),
            0,
        )
    };
    if rc != 0 || u32::from_ne_bytes(buf[..4].try_into().unwrap()) != 20 || buf[4..].iter().all(|b| *b == 0) {
        return Err(INVALID);
    }
    Ok(buf[4..].iter().map(|b| format!("{b:02x}")).collect())
}

fn identity(dir: &File) -> Check<Value> {
    let mut stat = MaybeUninit::<libc::stat>::uninit();
    if unsafe { libc::fstat(dir.as_raw_fd(), stat.as_mut_ptr()) } != 0 {
        return Err(INVALID);
    }
    let s = unsafe { stat.assume_init() };
    if s.st_ino == 0 || s.st_birthtime <= 0 {
        return Err(INVALID);
    }
    Ok(json!({"inode": s.st_ino.to_string(), "birthSec": s.st_birthtime.to_string(), "birthNsec": s.st_birthtime_nsec.to_string()}))
}

// fdopendir owns its descriptor. Open "." relative to the pinned folder to obtain a fresh directory cursor.
fn empty(dir: &File) -> Check<()> {
    use std::os::fd::IntoRawFd;
    let fd = directory(dir, ".")?.into_raw_fd();
    let stream = unsafe { libc::fdopendir(fd) };
    if stream.is_null() {
        unsafe {
            libc::close(fd);
        }
        return Err(INVALID);
    }
    let result = loop {
        unsafe {
            *libc::__error() = 0;
        }
        let entry = unsafe { libc::readdir(stream) };
        if entry.is_null() {
            break if unsafe { *libc::__error() } == 0 { Ok(()) } else { Err(INVALID) };
        }
        let bytes = unsafe { CStr::from_ptr((*entry).d_name.as_ptr()) }.to_bytes();
        if bytes != b"." && bytes != b".." && bytes != b".DS_Store" {
            break Err(INVALID);
        }
    };
    unsafe {
        libc::closedir(stream);
    }
    result
}

fn hex(s: &Value, len: usize) -> bool {
    s.as_str()
        .is_some_and(|s| s.len() == len && s.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)))
}

fn valid_id(id: &Value) -> bool {
    ["inode", "birthSec", "birthNsec"].iter().all(|field| {
        id[*field]
            .as_str()
            .and_then(|s| s.parse::<u64>().ok())
            .is_some_and(|v| if *field == "birthNsec" { v < 1_000_000_000 } else { v != 0 })
    })
}

fn valid_intent(record: &Value) -> bool {
    hex(&record["volume"], 32) && hex(&record["marker"], 64) && valid_id(&record["root"])
}

fn valid_record(record: &Value) -> bool {
    valid_intent(record) && valid_id(&record["tools"]) && valid_id(&record["models"])
}

fn valid_staged(record: &Value) -> bool {
    valid_record(record) && hex(&record["stageName"], 64) && valid_id(&record["stage"]) && valid_id(&record["markerId"])
}

fn inspect(dir: &File, expected: &Value) -> Check<()> {
    if volume(dir)? != expected["volume"] || identity(dir)? != expected["root"] {
        return Err(INVALID);
    }
    let marker = open_at(dir, OsStr::new(MARKER), libc::O_NONBLOCK)?;
    let m = marker.metadata().map_err(|_| INVALID)?;
    if !m.is_file() || m.nlink() != 1 || m.len() != 64 {
        return Err(INVALID);
    }
    let mut bytes = Vec::new();
    marker.take(65).read_to_end(&mut bytes).map_err(|_| INVALID)?;
    if Some(bytes.as_slice()) != expected["marker"].as_str().map(str::as_bytes) {
        return Err(INVALID);
    }
    for key in ["tools", "models"] {
        let sub = directory(dir, key)?;
        if volume(&sub)? != expected["volume"] || identity(&sub)? != expected[key] {
            return Err(INVALID);
        }
        if unsafe { libc::faccessat(sub.as_raw_fd(), c".".as_ptr(), libc::W_OK | libc::X_OK, 0) } != 0 {
            return Err(INVALID);
        }
    }
    Ok(())
}

fn create_dir(parent: &File, child: &str) -> Check<File> {
    let c = name(OsStr::new(child))?;
    if unsafe { libc::mkdirat(parent.as_raw_fd(), c.as_ptr(), 0o700) } != 0 {
        return Err(INVALID);
    }
    let dir = directory(parent, child)?;
    if volume(&dir)? != volume(parent)? {
        return Err(INVALID);
    }
    Ok(dir)
}

// Build all three entries under a new random name. Nothing is published under its permanent name until
// the private preference file has recorded the identities of all three and the containing directory.
// A crash during staging can leave an unused hidden directory. It is never adopted or deleted on retry.
fn stage(dir: &File, intent: &Value) -> Check<Value> {
    let suffix = crate::token::new_token().map_err(|_| SETTINGS)?;
    let staging = create_dir(dir, &format!(".ao-download-setup-{suffix}"))?;
    empty(&staging)?;
    let mut record = intent.clone();
    record["stageName"] = json!(suffix);
    record["stage"] = identity(&staging)?;
    let mut marker = open_at(&staging, OsStr::new(MARKER), libc::O_WRONLY | libc::O_CREAT | libc::O_EXCL)?;
    marker
        .write_all(record["marker"].as_str().ok_or(SETTINGS)?.as_bytes())
        .and_then(|_| marker.sync_all())
        .map_err(|_| INVALID)?;
    record["markerId"] = identity(&marker)?;
    for key in ["tools", "models"] {
        record[key] = identity(&create_dir(&staging, key)?)?;
    }
    staging.sync_all().and_then(|_| dir.sync_all()).map_err(|_| INVALID)?;
    Ok(record)
}

// Resume an interrupted publication by checking the target of each completed rename. Exclusive rename
// refuses any pre-existing entry, including a symlink. Never recreate a missing enrolled entry.
fn publish(dir: &File, record: &Value) -> Check<()> {
    if !hex(&record["stageName"], 64) {
        return Err(SETTINGS);
    }
    let stage_name = format!(".ao-download-setup-{}", record["stageName"].as_str().ok_or(SETTINGS)?);
    let staging = directory(dir, &stage_name)?;
    if identity(&staging)? != record["stage"] || volume(&staging)? != record["volume"] {
        return Err(INVALID);
    }
    for (entry, id, flags) in [
        (MARKER, "markerId", libc::O_NONBLOCK),
        ("tools", "tools", DIR),
        ("models", "models", DIR),
    ] {
        if let Ok(target) = open_at(dir, OsStr::new(entry), flags) {
            if identity(&target)? != record[id] {
                return Err(INVALID);
            }
            continue;
        }
        let source = open_at(&staging, OsStr::new(entry), flags)?;
        if identity(&source)? != record[id] {
            return Err(INVALID);
        }
        let component = name(OsStr::new(entry))?;
        if unsafe {
            libc::renameatx_np(
                staging.as_raw_fd(),
                component.as_ptr(),
                dir.as_raw_fd(),
                component.as_ptr(),
                libc::RENAME_EXCL,
            )
        } != 0
        {
            return Err(INVALID);
        }
    }
    dir.sync_all().map_err(|_| INVALID)?;
    inspect(dir, record)
}

fn defaults() -> Value {
    json!({"version": 1, "selected": null, "folders": {}, "enrolling": {}})
}

fn load(data: &Path) -> Check<Value> {
    let p = data.join(PREFS);
    let f = match OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(p)
    {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(defaults()),
        other => other.map_err(|_| SETTINGS)?,
    };
    if !f.metadata().map_err(|_| SETTINGS)?.is_file() {
        return Err(SETTINGS);
    }
    let v: Value = serde_json::from_reader(f).map_err(|_| SETTINGS)?;
    let folders = v["folders"].as_object().ok_or(SETTINGS)?;
    let enrolling = v["enrolling"].as_object().ok_or(SETTINGS)?;
    if !enrolling.iter().all(|(folder, intent)| {
        Path::new(folder).is_absolute()
            && !folders.contains_key(folder)
            && valid_intent(intent)
            && (intent.get("stageName").is_none() || valid_staged(intent))
    }) || v["version"] != 1
        || !folders.iter().all(|(k, r)| Path::new(k).is_absolute() && valid_record(r))
        || !matches!(v.get("selected"), Some(Value::Null)) && !v["selected"].as_str().is_some_and(|s| folders.contains_key(s))
    {
        return Err(SETTINGS);
    }
    Ok(v)
}

pub(crate) struct Locations {
    sync_directory: SyncDirectory,
    data: PathBuf,
    active: Result<Value, &'static str>,
    prefs: Check<Value>,
}

impl Locations {
    pub(crate) fn open(data: PathBuf) -> Self {
        let prefs = load(&data);
        let active = prefs
            .as_ref()
            .map(|v| match v["selected"].as_str() {
                Some(folder) => json!({"folder": folder, "identity": v["folders"][folder], "localSettings": local_settings(&data).is_ok()}),
                None => Value::Null,
            })
            .map_err(|_| SETTINGS);
        Self {
            data,
            active,
            prefs,
            sync_directory,
        }
    }

    /// Missing media retains its private expected identity so later operations can verify a reconnect.
    /// A damaged private preference has no identity and explicitly disables both download roots.
    pub(crate) fn worker_descriptor(&self) -> Option<String> {
        let snapshot = match &self.active {
            Ok(Value::Null) => return None,
            Ok(active) if active["localSettings"] == true => {
                let id = &active["identity"];
                json!({"version": 1, "mode": "external", "folder": active["folder"], "volume": id["volume"],
                    "marker": id["marker"], "root": id["root"], "tools": id["tools"], "models": id["models"]})
            }
            _ => json!({"version": 1, "mode": "unavailable"}),
        };
        Some(snapshot.to_string())
    }

    pub(crate) fn status(&self) -> Reply {
        let Ok(prefs) = self.prefs.as_ref() else {
            // There is no trustworthy folder name to display. Keep the explicit reset control reachable.
            return Ok(Some(json!({"folder": "", "available": false, "pending": false, "custom": true})));
        };
        let selected = &prefs["selected"];
        let pending = self
            .active
            .as_ref()
            .map_or(true, |active| active.get("folder").unwrap_or(&Value::Null) != selected);
        let Some(folder) = selected.as_str() else {
            return Ok(Some(
                json!({"folder": self.data, "available": true, "pending": pending, "custom": false}),
            ));
        };
        let available = local_settings(&self.data).and_then(|()| root(Path::new(folder), &self.data))
            .and_then(|dir| inspect(&dir, &prefs["folders"][folder]))
            .is_ok();
        Ok(Some(
            json!({"folder": folder, "available": available, "pending": pending, "custom": true}),
        ))
    }

    fn persist(&mut self, prefs: &Value) -> Check<()> {
        if let Err(error) = save(&self.data, prefs, self.sync_directory) {
            // The rename may already have happened. Read the durable selection again on the next attempt.
            self.prefs = load(&self.data);
            return Err(error);
        }
        self.prefs = Ok(prefs.clone());
        Ok(())
    }

    fn enroll(&mut self, prefs: &mut Value, dir: &File, folder: &str) -> Check<Value> {
        if prefs["enrolling"][folder].is_null() {
            empty(dir)?;
            prefs["enrolling"][folder] = json!({"volume": volume(dir)?, "root": identity(dir)?,
                "marker": crate::token::new_token().map_err(|_| SETTINGS)?});
            self.persist(prefs)?;
        }
        let intent = &prefs["enrolling"][folder];
        if volume(dir)? != intent["volume"] || identity(dir)? != intent["root"] || !hex(&intent["marker"], 64) {
            return Err(INVALID);
        }
        if intent["stageName"].is_null() {
            prefs["enrolling"][folder] = stage(dir, intent)?;
            self.persist(prefs)?;
        }
        let record = prefs["enrolling"][folder].clone();
        publish(dir, &record)?;
        prefs["enrolling"].as_object_mut().ok_or(SETTINGS)?.remove(folder);
        Ok(
            json!({"root": record["root"], "volume": record["volume"], "marker": record["marker"],
            "tools": record["tools"], "models": record["models"]}),
        )
    }

    pub(crate) fn select(&mut self, folder: Option<&str>) -> Reply {
        // Only an explicit reset recovers damaged private preferences; existing managed folders are left untouched.
        let mut prefs = match (&self.prefs, folder) {
            (Ok(v), _) => v.clone(),
            (Err(_), None) => defaults(),
            (Err(_), Some(_)) => return Err(SETTINGS),
        };
        // If a previous save failed after rename, ensure its journal is durable before touching its external folder.
        (self.sync_directory)(&self.data).map_err(|_| SETTINGS)?;
        let mut selected = folder.map(str::to_owned);
        if let Some(folder) = folder {
            local_settings(&self.data)?;
            let p = Path::new(folder);
            let dir = root(p, &self.data)?;
            // Case-insensitive filesystems can resolve several spellings to the same directory. A
            // replacement is never a fresh enrollment merely because the newly chosen spelling differs.
            let here = dir.metadata().map_err(|_| INVALID)?;
            let known = ["folders", "enrolling"]
                .iter()
                .flat_map(|key| prefs[*key].as_object().into_iter().flat_map(|m| m.keys()))
                .find(|key| {
                    key.as_str() == folder || fs::metadata(key).is_ok_and(|other| (other.dev(), other.ino()) == (here.dev(), here.ino()))
                })
                .cloned();
            let canonical = canonical_key(&dir)?;
            let folder = known.as_deref().unwrap_or(&canonical);
            selected = Some(folder.to_owned());
            if !prefs["folders"][folder].is_null() {
                inspect(&dir, &prefs["folders"][folder])?;
            } else {
                prefs["folders"][folder] = self.enroll(&mut prefs, &dir, folder)?;
            }
            // A replacement between validation and persistence cannot become an accepted selection.
            inspect(&root(Path::new(folder), &self.data)?, &prefs["folders"][folder])?;
        }
        prefs["selected"] = json!(selected);
        self.persist(&prefs)?;
        self.status()
    }
}

#[cfg(test)]
mod enrollment_tests {
    use super::*;

    #[test]
    fn failing_to_sync_the_private_intent_stops_before_any_external_write_and_can_retry() {
        let tmp = std::env::temp_dir()
            .canonicalize()
            .unwrap()
            .join(crate::token::new_token().unwrap());
        let data = tmp.join("private");
        let candidate = tmp.join("candidate");
        fs::create_dir_all(data.join("settings")).unwrap();
        fs::create_dir(&candidate).unwrap();
        let mut locations = Locations::open(data);
        locations.sync_directory = |dir| {
            if dir.join(PREFS).exists() {
                return Err(std::io::Error::other("injected failure after rename"));
            }
            sync_directory(dir)
        };
        assert!(locations.select(candidate.to_str()).is_err());
        assert_eq!(fs::read_dir(&candidate).unwrap().count(), 0);
        assert_eq!(locations.status().unwrap().unwrap()["custom"], false);
        locations.sync_directory = sync_directory;
        assert_eq!(locations.select(candidate.to_str()).unwrap().unwrap()["available"], true);
        fs::remove_dir_all(tmp).unwrap();
    }

    #[test]
    fn resumes_interrupted_exclusive_publication_without_overwriting_unowned_content() {
        let tmp = std::env::temp_dir()
            .canonicalize()
            .unwrap()
            .join(crate::token::new_token().unwrap());
        let data = tmp.join("private");
        let candidate = tmp.join("candidate");
        fs::create_dir_all(data.join("settings")).unwrap();
        fs::create_dir(&candidate).unwrap();
        let dir = root(&candidate, &data).unwrap();
        let folder = candidate.to_str().unwrap();
        let intent =
            json!({"volume": volume(&dir).unwrap(), "root": identity(&dir).unwrap(), "marker": crate::token::new_token().unwrap()});
        let record = stage(&dir, &intent).unwrap();
        let staged = candidate.join(format!(".ao-download-setup-{}", record["stageName"].as_str().unwrap()));
        let mut prefs = defaults();
        prefs["enrolling"][folder] = record;
        save(&data, &prefs, sync_directory).unwrap();
        fs::rename(staged.join(MARKER), candidate.join(MARKER)).unwrap();
        // A conflicting entry between staging and publishing stays intact.
        fs::write(candidate.join("tools"), b"my file").unwrap();
        let mut locations = Locations::open(data.clone());
        assert!(locations.select(Some(folder)).is_err());
        assert_eq!(fs::read(candidate.join("tools")).unwrap(), b"my file");
        assert_eq!(locations.status().unwrap().unwrap()["custom"], false);
        fs::rename(candidate.join("tools"), tmp.join("kept")).unwrap();
        let result = Locations::open(data).select(Some(folder)).unwrap().unwrap();
        assert_eq!(result["pending"], true);
        assert_eq!(result["available"], true);
        fs::remove_dir_all(tmp).unwrap();
    }
}
