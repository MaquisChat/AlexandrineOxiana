//! The allow-listed environment the shell gives the library service (R153, R155 rule 4): never the
//! shell's own. Only the names below pass from the shell's environment; the shell then sets the
//! service's own configuration. The service passes a subset on to the media worker
//! (`workerEnv` in packages/library/src/worker-client.ts).

use std::ffi::{OsStr, OsString};
use std::path::Path;

/// Names passed from the shell's environment to the service, each with the reason.
pub const PASSED_NAMES: &[(&str, &str)] = &[
    ("PATH", "finding the system Perl that runs ExifTool, and (passed on) the worker's tools; the tools folder's bin is put first"),
    ("HOME", "the default settings folder, and the OS keychain"),
    ("USER", "user lookups by the keychain and the worker's tools"),
    ("LOGNAME", "user lookups by the keychain and the worker's tools"),
    ("TMPDIR", "temporary files"),
    ("TEMP", "temporary files (Windows)"),
    ("TMP", "temporary files (Windows)"),
    ("LANG", "the user's locale"),
    ("LANGUAGE", "the user's locale"),
    ("TZ", "the user's time zone (audit times, R93)"),
    ("DBUS_SESSION_BUS_ADDRESS", "the OS keychain on Linux (Secret Service), and browser cookie decryption by the worker's downloader"),
    ("HTTP_PROXY", "the user's proxy for lookups and downloads"),
    ("HTTPS_PROXY", "the user's proxy for lookups and downloads"),
    ("NO_PROXY", "the user's proxy for lookups and downloads"),
    ("ALL_PROXY", "the user's proxy for lookups and downloads"),
    ("http_proxy", "the user's proxy for lookups and downloads"),
    ("https_proxy", "the user's proxy for lookups and downloads"),
    ("no_proxy", "the user's proxy for lookups and downloads"),
    ("all_proxy", "the user's proxy for lookups and downloads"),
    ("SSL_CERT_FILE", "a custom certificate authority (institutional proxies)"),
    ("SSL_CERT_DIR", "a custom certificate authority (institutional proxies)"),
    ("TESSDATA_PREFIX", "OCR language data, passed on to the worker"),
];

/// Prefixes passed from the shell's environment: `LC_*` (locale) and `XDG_*` (the platform's
/// settings, cache and runtime folders on Linux; the keychain's runtime socket).
pub const PASSED_PREFIXES: &[&str] = &["LC_", "XDG_"];

/// Never passed, whatever the lists above say: each can make Node load code from outside the
/// service folder (R153), is a secret travelling on standard input (R98, R155), or is supplied only by the shell.
pub const NEVER_PASSED: &[&str] = &[
    "NODE_OPTIONS",
    "NODE_PATH",
    "NAPI_RS_NATIVE_LIBRARY_PATH",
    "AO_SERVICE_TOKEN",
    "AO_WORKER_TOKEN",
    "AO_PASSPHRASE",
    "AO_EXTERNAL_DOWNLOAD_LOCATION",
];

fn passes(name: &OsStr) -> bool {
    let Some(name) = name.to_str() else { return false };
    if NEVER_PASSED.iter().any(|n| n.eq_ignore_ascii_case(name)) {
        return false;
    }
    PASSED_NAMES.iter().any(|(n, _)| *n == name) || PASSED_PREFIXES.iter().any(|p| name.starts_with(p))
}

/// What the shell configures for the service.
pub struct ServiceConfig<'a> {
    /// The packaged media worker (AO_WORKER_BIN); without one the service runs with AO_NO_WORKER=1.
    pub worker_bin: Option<&'a Path>,
    /// The app settings folder (AO_CONFIG_DIR): settings, pairings, the outbox (R159: under the
    /// shell's own data folder, so nothing is split across two places).
    pub config_dir: &'a Path,
    /// The tools folder (AO_TOOLS_DIR): yt-dlp, and ffmpeg/tesseract under `bin/`.
    pub tools_dir: &'a Path,
    /// The speech models folder (AO_MODELS_DIR).
    pub models_dir: &'a Path,
    /// Immutable startup selection from the macOS shell; absent for normal private storage.
    pub external_downloads: Option<&'a str>,
}

/// The service's whole environment: the allow-listed part of `parent`, then the shell's settings.
pub fn service_env<I>(parent: I, cfg: &ServiceConfig<'_>) -> Vec<(OsString, OsString)>
where
    I: IntoIterator<Item = (OsString, OsString)>,
{
    let mut out: Vec<(OsString, OsString)> = parent.into_iter().filter(|(k, _)| passes(k)).collect();
    let search_path = match out.iter().position(|(k, _)| k == "PATH") {
        Some(i) => out.remove(i).1,
        None => OsString::new(),
    };
    let path = if let Some(descriptor) = cfg.external_downloads {
        // On macOS optional tools run only from verified private staging. Do not search an external
        // volume, an inherited PATH, or the previous private tools installation for executables.
        out.push(("AO_EXTERNAL_DOWNLOAD_LOCATION".into(), descriptor.into()));
        OsString::from("/usr/bin:/bin:/usr/sbin:/sbin")
    } else {
        let mut dirs = vec![cfg.tools_dir.join("bin")];
        dirs.extend(std::env::split_paths(&search_path).filter(|p| p.is_absolute()));
        std::env::join_paths(dirs).unwrap_or(search_path)
    };
    out.push(("PATH".into(), path));
    out.push(("AO_SERVICE_PORT".into(), "0".into()));
    out.push(("AO_CONFIG_DIR".into(), cfg.config_dir.as_os_str().to_owned()));
    out.push(("AO_TOOLS_DIR".into(), cfg.tools_dir.as_os_str().to_owned()));
    out.push(("AO_MODELS_DIR".into(), cfg.models_dir.as_os_str().to_owned()));
    match cfg.worker_bin {
        Some(w) => out.push(("AO_WORKER_BIN".into(), w.as_os_str().to_owned())),
        None => out.push(("AO_NO_WORKER".into(), "1".into())),
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn parent() -> Vec<(OsString, OsString)> {
        [
            ("PATH", "/usr/bin:/bin"),
            ("AO_EXTERNAL_DOWNLOAD_LOCATION", "ambient"),
            ("ao_external_download_location", "other-spelling"),
            ("HOME", "/home/r"),
            ("LANG", "de_DE.UTF-8"),
            ("LC_TIME", "en_GB.UTF-8"),
            ("XDG_CONFIG_HOME", "/home/r/.config"),
            ("TZ", "Europe/Berlin"),
            ("HTTPS_PROXY", "http://proxy:3128"),
            ("NODE_OPTIONS", "--require /tmp/evil.js"),
            ("NODE_PATH", "/tmp/mods"),
            ("NAPI_RS_NATIVE_LIBRARY_PATH", "/tmp/x.node"),
            ("AO_SERVICE_TOKEN", "leaked-token-0123456789abcdef0123456789"),
            ("ao_worker_token", "leaked"),
            ("AO_PASSPHRASE", "secret"),
            ("AO_LIBRARY", "/somewhere"),
            ("AO_WORKER_BIN", "/tmp/not-ours"),
            ("NODE_ENV", "test"),
            ("SOME_APP_SECRET", "s3cret"),
            ("LD_PRELOAD", "/tmp/evil.so"),
            ("DYLD_INSERT_LIBRARIES", "/tmp/evil.dylib"),
            ("PYTHONPATH", "/tmp/py"),
        ]
        .into_iter()
        .map(|(k, v)| (OsString::from(k), OsString::from(v)))
        .collect()
    }

    fn get<'a>(env: &'a [(OsString, OsString)], k: &str) -> Option<&'a OsString> {
        env.iter().find(|(n, _)| n == k).map(|(_, v)| v)
    }

    #[test]
    fn passes_only_the_allow_list_and_sets_the_services_configuration() {
        let tools = PathBuf::from("/data/tools");
        let models = PathBuf::from("/data/models");
        let worker = PathBuf::from("/app/ao-worker/ao-worker");
        let settings = PathBuf::from("/data/settings");
        let env = service_env(parent(), &ServiceConfig { worker_bin: Some(&worker), config_dir: &settings, tools_dir: &tools, models_dir: &models, external_downloads: None });
        let mut names: Vec<String> = env.iter().map(|(k, _)| k.to_string_lossy().into_owned()).collect();
        names.sort();
        assert_eq!(
            names,
            ["AO_CONFIG_DIR", "AO_MODELS_DIR", "AO_SERVICE_PORT", "AO_TOOLS_DIR", "AO_WORKER_BIN", "HOME", "HTTPS_PROXY", "LANG", "LC_TIME", "PATH", "TZ", "XDG_CONFIG_HOME"]
        );
        assert_eq!(get(&env, "AO_SERVICE_PORT").unwrap(), "0");
        assert_eq!(get(&env, "AO_WORKER_BIN").unwrap(), "/app/ao-worker/ao-worker");
        assert_eq!(get(&env, "AO_TOOLS_DIR").unwrap(), "/data/tools");
        // R159: the app settings (pairings, the outbox) live under the shell's own data folder too.
        assert_eq!(get(&env, "AO_CONFIG_DIR").unwrap(), "/data/settings");
        assert_eq!(get(&env, "AO_MODELS_DIR").unwrap(), "/data/models");
        let path: Vec<PathBuf> = std::env::split_paths(get(&env, "PATH").unwrap()).collect();
        assert_eq!(path, [PathBuf::from("/data/tools/bin"), PathBuf::from("/usr/bin"), PathBuf::from("/bin")]);
    }

    #[test]
    fn a_shell_owned_descriptor_uses_only_system_search_paths_and_leaves_cache_roots_private() {
        let private = Path::new("/private/tools");
        let models = Path::new("/private/models");
        let config = Path::new("/private/settings");
        for selection in [r#"{"version":1,"mode":"unavailable"}"#, r#"{"version":1,"mode":"external"}"#] {
            let cfg = ServiceConfig { worker_bin: None, config_dir: config, tools_dir: private, models_dir: models, external_downloads: Some(selection) };
            let mut ambient = parent();
            ambient.retain(|(key, _)| key != "PATH");
            ambient.push(("PATH".into(), "/Volumes/Drive/bin:/usr/local/bin".into()));
            let env = service_env(ambient, &cfg);
            assert_eq!(get(&env, "AO_EXTERNAL_DOWNLOAD_LOCATION").unwrap(), selection);
            assert!(get(&env, "ao_external_download_location").is_none());
            assert_eq!(get(&env, "AO_TOOLS_DIR").unwrap(), private);
            assert_eq!(get(&env, "AO_MODELS_DIR").unwrap(), models);
            assert_eq!(get(&env, "AO_CONFIG_DIR").unwrap(), config);
            assert_eq!(get(&env, "PATH").unwrap(), "/usr/bin:/bin:/usr/sbin:/sbin");
        }
    }

    #[test]
    fn no_worker_means_ao_no_worker() {
        let tools = PathBuf::from("/t");
        let env = service_env(parent(), &ServiceConfig { worker_bin: None, tools_dir: &tools, models_dir: &tools, config_dir: &tools, external_downloads: None });
        assert_eq!(get(&env, "AO_NO_WORKER").unwrap(), "1");
        assert!(get(&env, "AO_WORKER_BIN").is_none());
    }

    #[test]
    fn never_passes_a_token_or_a_code_loading_variable_even_by_prefix() {
        for (n, _) in PASSED_NAMES {
            assert!(!NEVER_PASSED.contains(n));
        }
        let parent = vec![(OsString::from("XDG_NODE_OPTIONS"), OsString::from("x")), (OsString::from("NODE_OPTIONS"), OsString::from("y"))];
        let t = PathBuf::from("/t");
        let env = service_env(parent, &ServiceConfig { worker_bin: None, tools_dir: &t, models_dir: &t, config_dir: &t, external_downloads: None });
        assert!(get(&env, "NODE_OPTIONS").is_none());
        // An XDG_ name is passed by prefix; it is not one of the redirecting names.
        assert!(get(&env, "XDG_NODE_OPTIONS").is_some());
    }

    #[test]
    fn a_missing_path_still_gets_the_tools_folder() {
        let t = PathBuf::from("/t");
        let env = service_env(Vec::new(), &ServiceConfig { worker_bin: None, tools_dir: &t, models_dir: &t, config_dir: &t, external_downloads: None });
        let path: Vec<PathBuf> = std::env::split_paths(get(&env, "PATH").unwrap()).collect();
        assert_eq!(path, [PathBuf::from("/t/bin")]);
        // Empty and relative entries (the current folder, or one under it) are dropped.
        let env = service_env(vec![(OsString::from("PATH"), OsString::from("/usr/bin::.:bin:./x:/bin:"))], &ServiceConfig { worker_bin: None, tools_dir: &t, models_dir: &t, config_dir: &t, external_downloads: None });
        let path: Vec<PathBuf> = std::env::split_paths(get(&env, "PATH").unwrap()).collect();
        assert_eq!(path, [PathBuf::from("/t/bin"), PathBuf::from("/usr/bin"), PathBuf::from("/bin")]);
    }
}
