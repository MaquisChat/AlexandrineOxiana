//! The configured location is separate from the immutable selection taken at launch.
//! The service continues to use its private directories until it supports verified external storage.
use serde_json::Value;
#[cfg(not(target_os = "macos"))]
use std::path::PathBuf;
#[cfg(target_os = "macos")]
mod macos;
#[cfg(any(target_os = "macos", all(test, unix)))]
mod private;
#[cfg(test)]
mod tests;

pub(crate) type Reply = Result<Option<Value>, &'static str>;

#[cfg(not(target_os = "macos"))]
pub(crate) struct Locations;
#[cfg(not(target_os = "macos"))]
impl Locations {
    pub(crate) fn open(_: PathBuf) -> Self {
        Self
    }
    pub(crate) fn worker_descriptor(&self) -> Option<String> {
        None
    }
    pub(crate) fn status(&self) -> Reply {
        Ok(None)
    }
    pub(crate) fn select(&mut self, _: Option<&str>) -> Reply {
        Ok(None)
    }
}

#[cfg(target_os = "macos")]
pub(crate) use macos::Locations;
#[cfg(any(target_os = "macos", all(test, unix)))]
const PREFS: &str = "download-location.v1.json";
