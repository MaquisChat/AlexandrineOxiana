"""Descriptor-bound storage checks with both synthetic and native Darwin identities."""
import ctypes
import errno
import hashlib
import io
import os
import struct
import sys
from dataclasses import replace
from types import SimpleNamespace

import pytest

from ao_worker import download_storage as storage


def test_darwin_creation_identity_does_not_depend_on_python_birthtime_ns(monkeypatch):
    inode, seconds, nanos = (1 << 63) + 7, 1_800_000_000, 123_456_789
    attributes = struct.pack("=HHIIIII", 5, 0, 0x02000200, 0, 0, 0, 0)
    payload = struct.pack("=IqqQ", 28, seconds, nanos, inode)

    def fill(attrs, result, size):
        assert attrs == attributes and size == len(payload)
        result.raw = payload
        return 0

    def descriptor(fd, attrs, result, size, flags):
        assert (fd, flags) == (12, 0)
        assert descriptor.argtypes == (ctypes.c_int, ctypes.c_void_p, ctypes.c_void_p, ctypes.c_size_t, ctypes.c_uint)
        return fill(attrs, result, size)

    def entry(fd, name, attrs, result, size, flags):
        assert (fd, name, flags) == (13, b"captured", 1)
        assert entry.argtypes == (ctypes.c_int, ctypes.c_char_p, ctypes.c_void_p, ctypes.c_void_p,
                                  ctypes.c_size_t, ctypes.c_ulong)
        return fill(attrs, result, size)

    monkeypatch.setattr(storage, "sys", SimpleNamespace(platform="darwin"))
    monkeypatch.setattr(storage.ctypes, "CDLL", lambda *args, **kwargs: SimpleNamespace(
        fgetattrlist=descriptor, getattrlistat=entry,
    ))
    monkeypatch.setattr(storage, "os", SimpleNamespace(
        fstat=lambda fd: SimpleNamespace(st_ino=inode, st_birthtime=float(seconds)),
        fsencode=os.fsencode, strerror=os.strerror,
    ))
    expected = storage.DirectoryIdentity(inode, seconds, nanos)
    storage._check_identity(12, expected)
    with pytest.raises(OSError) as mismatch:
        storage._check_identity(12, replace(expected, birth_nsec=nanos + 1))
    assert mismatch.value.errno == errno.ESTALE
    assert storage._entry_identity(13, "captured") == expected
    assert storage._removal_identity(expected) == f"{inode}:{seconds}{nanos:09d}".encode("ascii")

    def fail(*args):
        ctypes.set_errno(path_error)
        return -1

    monkeypatch.setattr(storage.ctypes, "CDLL", lambda *args, **kwargs: SimpleNamespace(getattrlistat=fail))
    path_error = errno.ENOENT
    assert storage._entry_identity(13, "captured") is None
    path_error = errno.EACCES
    with pytest.raises(PermissionError):
        storage._entry_identity(13, "captured")


@pytest.mark.skipif(sys.platform != "darwin", reason="requires macOS filesystem attributes")
def test_darwin_actual_creation_identity_and_removal(tmp_path):
    parent = os.open(tmp_path, os.O_RDONLY | os.O_DIRECTORY)
    try:
        (tmp_path / "regular").write_bytes(DATA)
        (tmp_path / "link").symlink_to("regular")
        with (tmp_path / "regular").open("rb") as file:
            info = os.fstat(file.fileno())
            assert not hasattr(info, "st_birthtime_ns")
            expected = storage._descriptor_identity(file.fileno())
            assert expected.inode == info.st_ino
            assert storage._entry_identity(parent, "regular") == expected
            assert storage._entry_identity(parent, "link").inode == (tmp_path / "link").lstat().st_ino
        assert storage._descriptor_identity(parent).inode == tmp_path.stat().st_ino
        with storage._directory(os.dup(parent), "ab" * 32, "tools") as directory:
            generation = put(directory)
            with directory.removing(generation) as captured:
                assert captured.read() == DATA
            assert not (tmp_path / generation).exists()
    finally:
        os.close(parent)


@pytest.fixture
def selected(tmp_path, monkeypatch, synthetic_storage_birth):
    root = tmp_path / "managed"
    root.mkdir()
    token = "ab" * 32
    (root / ".ao-download-location").write_bytes(token.encode())
    for name in ("tools", "models"):
        (root / name).mkdir()
    monkeypatch.setattr(storage, "_volume_uuid", lambda fd: "21" * 16)
    synthetic_storage_birth(123, 4)

    def identity(path):
        return storage.DirectoryIdentity(path.stat().st_ino, 123, 4)

    record = storage.DownloadLocation(str(root), "21" * 16, token, identity(root),
                                      identity(root / "tools"), identity(root / "models"))
    return root, record


DATA = b"verified bytes"
DIGEST = hashlib.sha256(DATA).hexdigest()


def put(directory):
    return directory.store(io.BytesIO(DATA), size=len(DATA), sha256=DIGEST)


def test_distinct_generations_without_hardlinks(selected, monkeypatch):
    root, record = selected
    monkeypatch.setattr(os, "link", lambda *a, **kw: pytest.fail("hard links unavailable"))
    with storage.open_storage(record, "tools") as directory:
        with directory.child("package", create=True) as package:
            first, second = put(package), put(package)
            assert first != second
            for name in (first, second):
                with package.open_file(name) as stream:
                    assert stream.read() == DATA
    assert {p.name for p in (root / "tools" / "package").iterdir()} == {first, second}


def test_crash_before_receipt_leaves_an_inert_generation_and_retry_succeeds(selected):
    root, record = selected
    folder = root / "tools"

    class Crash(io.BytesIO):
        def read(self, n):
            if self.tell():
                os._exit(72)
            return super().read(n)

    child = os.fork()
    if child == 0:
        try:
            with storage.open_storage(record, "tools") as directory:
                directory.store(Crash(DATA), size=len(DATA), sha256=DIGEST)
        finally:
            os._exit(73)
    _, status = os.waitpid(child, 0)
    assert os.waitstatus_to_exitcode(status) == 72
    orphan, = folder.iterdir()
    with storage.open_storage(record, "tools") as directory:
        name = put(directory)
        assert name != orphan.name
        with directory.open_file(name) as stream:
            assert stream.read() == DATA
    assert orphan.exists()


@pytest.mark.parametrize("damage", ["absent", "substitute", "marker", "marker-link", "wrong-volume",
                                    "tool-identity", "birth", "component-link", "root-link", "ancestor-link"])
def test_unavailable_storage_is_never_recreated(selected, damage):
    root, record = selected
    marker = root / ".ao-download-location"
    if damage == "absent":
        root.rename(root.with_name("gone"))
    elif damage == "substitute":
        root.rename(root.with_name("original"))
        root.mkdir()
        (root / "tools").mkdir()
        marker.write_text(record.marker)
    elif damage == "marker":
        marker.write_text("cd" * 32)
    elif damage == "marker-link":
        marker.rename(root / "elsewhere")
        marker.symlink_to(root / "elsewhere")
    elif damage == "wrong-volume":
        record = replace(record, volume_uuid="45" * 16)
    elif damage == "tool-identity":
        record = replace(record, tools=record.models)
    elif damage == "birth":
        record = replace(record, folder=replace(record.folder, birth_nsec=5))
    elif damage == "component-link":
        (root / "tools").rename(root / "original")
        (root / "tools").symlink_to(root / "original")
    elif damage == "root-link":
        root.rename(root.with_name("original"))
        root.symlink_to(root.with_name("original"))
    else:
        alias = root.parent / "alias"
        alias.symlink_to(root.parent)
        record = replace(record, folder_path=str(alias / root.name))
    with pytest.raises(OSError), storage.open_storage(record, "tools"):
        pytest.fail("accepted a different location")
    if damage == "absent":
        assert not root.exists()


@pytest.mark.parametrize("name", ["../escape", "/escape", "..", ".", "", "a/b", "a\\b", ".ao-download-location"])
def test_only_single_artifact_names(selected, name):
    _, record = selected
    with storage.open_storage(record, "models") as directory:
        with pytest.raises(ValueError), directory.child(name, create=True):
            pass
        with pytest.raises(ValueError), directory.open_file(name):
            pass


def test_no_symlinks_or_linked_payloads(selected, tmp_path):
    root, record = selected
    target = tmp_path / "outside"
    target.mkdir()
    (root / "tools" / "package").symlink_to(target)
    (target / "target").write_bytes(DATA)
    symlink_name = ".ao-artifact-" + "0" * 32
    linked_name = ".ao-artifact-" + "1" * 32
    (root / "tools" / symlink_name).symlink_to(target / "target")
    os.link(target / "target", root / "tools" / linked_name)
    with storage.open_storage(record, "tools") as directory:
        with pytest.raises(OSError), directory.child("package", create=True):
            pass
        for name in (symlink_name, linked_name):
            with pytest.raises(OSError), directory.open_file(name):
                pass
    assert (target / "target").read_bytes() == DATA


def test_root_replacement_during_stream_never_touches_substitute(selected):
    root, record = selected

    class Swap(io.BytesIO):
        def read(self, n):
            if root.exists() and not root.with_name("original").exists():
                root.rename(root.with_name("original"))
                (root / "tools").mkdir(parents=True)
                (root / "tools" / "sentinel").write_text("keep")
            return super().read(n)

    with storage.open_storage(record, "tools") as directory:
        name = directory.store(Swap(DATA), size=len(DATA), sha256=DIGEST)
    assert [p.name for p in (root / "tools").iterdir()] == ["sentinel"]
    assert (root.with_name("original") / "tools" / name).read_bytes() == DATA


@pytest.mark.parametrize("failure", ["size", "digest", "cancel"])
def test_failed_store_removes_only_owned_file(selected, failure):
    root, record = selected
    (root / "models" / "keep").write_text("another transaction")

    class Cancel(io.BytesIO):
        def read(self, n):
            if self.tell():
                raise InterruptedError()
            return super().read(n)

    source = Cancel(DATA) if failure == "cancel" else io.BytesIO(DATA)
    with storage.open_storage(record, "models") as directory, pytest.raises((ValueError, InterruptedError)):
        directory.store(source, size=1 if failure == "size" else len(DATA),
                          sha256="01" * 32 if failure == "digest" else DIGEST)
    assert [p.name for p in (root / "models").iterdir()] == ["keep"]


def test_read_context_cannot_outlive_the_directory(selected):
    _, record = selected
    with storage.open_storage(record, "tools") as tools:
        delayed = tools.open_file(put(tools))
    with storage.open_storage(record, "models") as models:
        put(models)
        with pytest.raises(ValueError), delayed:
            pass


def test_replaced_generation_is_neither_returned_nor_cleaned(selected):
    root, record = selected
    folder = root / "tools"

    class Replace(io.BytesIO):
        def read(self, n):
            if not self.tell():
                staging, = folder.glob(".ao-artifact-*")
                staging.rename(folder / "moved")
                staging.write_text("another writer")
            return super().read(n)

    with storage.open_storage(record, "tools") as directory, pytest.raises(OSError):
        directory.store(Replace(DATA), size=len(DATA), sha256=DIGEST)
    other, = folder.glob(".ao-artifact-*")
    assert other.read_text() == "another writer"


def test_darwin_uuid_probe_is_required_outside_macos(tmp_path):
    import sys

    if sys.platform == "darwin":
        pytest.skip("checks the unsupported host")
    fd = os.open(tmp_path, os.O_DIRECTORY | os.O_RDONLY)
    try:
        with pytest.raises(OSError):
            storage._volume_uuid(fd)
    finally:
        os.close(fd)


def test_verified_binding_follows_root_and_component(selected, tmp_path):
    _, first = selected
    second_root = tmp_path / "other"
    second_root.mkdir()
    for component in ("tools", "models"):
        (second_root / component).mkdir()
    second = replace(first, folder_path=str(second_root), marker="cd" * 32,
                     folder=replace(first.folder, inode=second_root.stat().st_ino),
                     tools=replace(first.tools, inode=(second_root / "tools").stat().st_ino),
                     models=replace(first.models, inode=(second_root / "models").stat().st_ino))
    (second_root / ".ao-download-location").write_text(second.marker)
    seen = set()
    for record in (first, second):
        for component in ("tools", "models"):
            with storage.open_storage(record, component) as directory:
                assert directory.binding_id == record.marker
                assert directory.component == component
                seen.add((directory.binding_id, directory.component))
                with directory.child("package", create=True) as child:
                    assert (child.binding_id, child.component) == (record.marker, component)
                with pytest.raises(AttributeError):
                    directory.binding_id = "00" * 32
                with pytest.raises(AttributeError):
                    directory.component = "other"
            with pytest.raises(ValueError):
                _ = directory.binding_id
    assert len(seen) == 4
    with pytest.raises(OSError), storage.open_storage(replace(second, marker=first.marker), "tools"):
        pytest.fail("exposed binding for a mismatched marker")
