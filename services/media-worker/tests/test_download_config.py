"""The worker consumes the desktop's launch descriptor before running jobs."""
import json
import os
import subprocess
import sys
from dataclasses import FrozenInstanceError

import pytest

from ao_worker import download_config as config


ENV = "AO_EXTERNAL_DOWNLOAD_LOCATION"


def record():
    identity = {"inode": "18446744073709551615", "birthSec": "100", "birthNsec": "0"}
    return {"version": 1, "mode": "external", "folder": "/Volumes/研究 disk/Tools",
            "volume": "1a" * 16, "marker": "1f" * 32,
            "root": identity, "tools": dict(identity, inode="2"), "models": dict(identity, inode="3")}


@pytest.fixture(autouse=True)
def clean_start(monkeypatch, tmp_path):
    monkeypatch.setattr(config, "_config", None)
    monkeypatch.delenv(ENV, raising=False)
    monkeypatch.setenv("AO_CONFIG_DIR", str(tmp_path))


def test_absence_and_explicit_unavailable(monkeypatch):
    assert config.current().mode == "internal"
    monkeypatch.setenv(ENV, '{"version":1,"mode":"unavailable"}')
    assert config.initialize().mode == "unavailable"
    assert ENV not in os.environ
    assert config.initialize().mode == "unavailable"


def test_absent_descriptor_keeps_default():
    assert config.initialize().mode == "internal"


def test_valid_descriptor_is_consumed_once_and_not_inherited(monkeypatch, tmp_path):
    data = record()
    monkeypatch.setenv(ENV, json.dumps(data))
    saved = config.initialize()
    assert saved.mode == "external" and saved.location.folder_path == data["folder"]
    assert saved.location.volume_uuid == data["volume"] and saved.location.marker == data["marker"]
    assert saved.location.folder.inode == 2**64 - 1
    assert saved.location.tools.inode == 2 and saved.location.models.inode == 3
    assert saved.receipt_root == tmp_path / "external-download-receipts"
    assert not saved.receipt_root.exists()
    with pytest.raises(FrozenInstanceError):
        saved.mode = "internal"
    assert config.initialize() is saved and config.current() is saved
    assert ENV not in os.environ
    subprocess.run([sys.executable, "-I", "-S", "-c",
                    "import os,sys;sys.exit('AO_EXTERNAL_DOWNLOAD_LOCATION' in os.environ)"], check=True)


@pytest.mark.parametrize(("field", "value"), [
    ("version", True), ("version", 2), ("version", 1.0), ("mode", "internal"),
    ("folder", "/"), ("folder", "/tmp//d"), ("folder", "/tmp/../d"), ("folder", "x"), ("folder", "/x/"),
    ("folder", "/x\x00y"), ("folder", "/\ud800"), ("volume", "A"*32), ("volume", "f"*31),
    ("marker", "f"*63), ("root", {}), ("tools", []), ("receipt_root", "/elsewhere"),
])
def test_bad_field_is_unavailable(monkeypatch, field, value):
    monkeypatch.setenv(ENV, json.dumps(dict(record(), **{field: value})))
    assert config.initialize().mode == "unavailable" and ENV not in os.environ


@pytest.mark.parametrize(("field", "value"), [
    ("inode", 3), ("inode", "01"), ("inode", "0"), ("inode", str(2**64)), ("inode", "١"),
    ("inode", "1"*256), ("birthSec", "-1"), ("birthSec", "0"), ("birthNsec", "1000000000"),
    ("birthNsec", "+2"), ("unexpected", "1"),
])
def test_identity_requires_exact_canonical_decimal_strings(monkeypatch, field, value):
    data = record()
    data["models"][field] = value
    monkeypatch.setenv(ENV, json.dumps(data))
    assert config.initialize().mode == "unavailable"


@pytest.mark.parametrize("raw", ["", "null", "[]", "{", "["*2000 + "]"*2000,
                                  " "*64_000 + json.dumps(record()),
                                  json.dumps(record()).replace('"version": 1', '"version": 2,"version": 1')])
def test_malformed_or_oversized_is_unavailable(monkeypatch, raw):
    monkeypatch.setenv(ENV, raw)
    assert config.initialize().mode == "unavailable"


@pytest.mark.parametrize("directory", [None, "", "../untrusted", "/foo/../bar"])
def test_external_requires_trusted_config_directory(monkeypatch, directory):
    if directory is None:
        monkeypatch.delenv("AO_CONFIG_DIR")
    else:
        monkeypatch.setenv("AO_CONFIG_DIR", directory)
    monkeypatch.setenv(ENV, json.dumps(record()))
    assert config.initialize().mode == "unavailable"


def test_noncanonical_environment_name_is_removed_and_refused(monkeypatch):
    monkeypatch.setenv(ENV.lower(), json.dumps(record()))
    assert config.initialize().mode == "unavailable"
    assert ENV.lower() not in os.environ


def test_service_entry_consumes_descriptor_before_server_creation(monkeypatch):
    monkeypatch.setenv(ENV, json.dumps(record()))
    # Stand in only for the server factory; no socket, optional tools, or speech imports.
    probe = """
import os, sys, types
from ao_worker.__main__ import main
from ao_worker.download_config import current

def check_server(**kwargs):
    assert "AO_EXTERNAL_DOWNLOAD_LOCATION" not in os.environ
    assert current().mode == "external"
    raise SystemExit(0)

app = types.ModuleType("ao_worker.app")
app.make_server = check_server
sys.modules[app.__name__] = app
sys.exit(main())
"""
    subprocess.run([sys.executable, "-c", probe], input=b"a-secure-test-token-not-in-the-environment-123\n",
                   check=True, timeout=10)
