"""Process-local optional-download selection supplied by the desktop at startup."""
from __future__ import annotations

import json
import os
import re
from dataclasses import dataclass
from pathlib import Path
from typing import Literal

from .download_storage import DirectoryIdentity, DownloadLocation


@dataclass(frozen=True)
class DownloadConfig:
    mode: Literal["internal", "external", "unavailable"]
    location: DownloadLocation | None = None
    receipt_root: Path | None = None


_ENV = "AO_EXTERNAL_DOWNLOAD_LOCATION"
_MAX_BYTES = 16 * 1024
_INTERNAL = DownloadConfig("internal")
_UNAVAILABLE = DownloadConfig("unavailable")
_config: DownloadConfig | None = None


def _unique_object(pairs: list[tuple[str, object]]) -> dict:
    obj = dict(pairs)
    if len(obj) != len(pairs):
        raise ValueError("duplicate field")
    return obj


def _path(value: object) -> str:
    if not isinstance(value, str) or not value.startswith("/") or "\x00" in value:
        raise ValueError("invalid path")
    if any(part in {"", ".", ".."} for part in value.split("/")[1:]):
        raise ValueError("invalid path")
    value.encode("utf-8", "strict")
    return value


def _hex(value: object, length: int) -> str:
    if not isinstance(value, str) or len(value) != length or not re.fullmatch("[a-f0-9]+", value):
        raise ValueError("invalid hex field")
    return value


def _decimal(value: object, low: int, high: int) -> int:
    if not isinstance(value, str) or not re.fullmatch(r"0|[1-9][0-9]{0,19}", value):
        raise ValueError("invalid identity")
    n = int(value)
    if not low <= n <= high:
        raise ValueError("invalid identity")
    return n


def _identity(value: object) -> DirectoryIdentity:
    if not isinstance(value, dict) or value.keys() != {"inode", "birthSec", "birthNsec"}:
        raise ValueError("invalid identity fields")
    u64 = 2**64 - 1
    return DirectoryIdentity(_decimal(value["inode"], 1, u64), _decimal(value["birthSec"], 1, u64),
                             _decimal(value["birthNsec"], 0, 999_999_999))


def _decode(raw: str, config_dir: str | None) -> DownloadConfig:
    try:
        if len(raw) > _MAX_BYTES or len(raw.encode("utf-8")) > _MAX_BYTES:
            return _UNAVAILABLE
        obj = json.loads(raw, object_pairs_hook=_unique_object)
        if not isinstance(obj, dict) or type(obj.get("version")) is not int or obj["version"] != 1:
            return _UNAVAILABLE
        if obj.keys() != {"version", "mode", "folder", "volume", "marker", "root", "tools", "models"} or obj["mode"] != "external":
            # Includes the shell's explicit {"version":1,"mode":"unavailable"}.
            return _UNAVAILABLE
        volume = _hex(obj["volume"], 32)
        if volume == "0" * 32:
            return _UNAVAILABLE
        location = DownloadLocation(_path(obj["folder"]), volume, _hex(obj["marker"], 64),
                                    _identity(obj["root"]), _identity(obj["tools"]), _identity(obj["models"]))
        return DownloadConfig("external", location, Path(_path(config_dir)) / "external-download-receipts")
    except (ValueError, RecursionError):
        return _UNAVAILABLE


def initialize() -> DownloadConfig:
    """Consume the launch environment before importing the app or dispatching work."""
    global _config
    keys = [key for key in os.environ if key.upper() == _ENV]
    raw = {key: os.environ.pop(key) for key in keys}
    if _config is None:
        if not raw:
            _config = _INTERNAL
        elif raw.keys() == {_ENV}:
            _config = _decode(raw[_ENV], os.environ.get("AO_CONFIG_DIR"))
        else:
            _config = _UNAVAILABLE
    return _config


def current() -> DownloadConfig:
    """The long-lived worker's selection. Other entry points retain the default."""
    return _config if _config is not None else _INTERNAL
